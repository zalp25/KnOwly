"""Головне вікно: вибір джерел звуку, запуск/зупинка, живий транскрипт."""
import html
import math
import sys
import time
from datetime import datetime

from PySide6.QtCore import QObject, QSettings, Qt, QTimer, Signal
from PySide6.QtGui import QFont
from PySide6.QtWidgets import (
    QApplication, QCheckBox, QComboBox, QFileDialog, QGridLayout, QHBoxLayout, QLabel,
    QMainWindow, QMessageBox, QProgressBar, QPushButton, QTextBrowser, QVBoxLayout, QWidget,
)

from . import audio
from .stt import DEVICE, Transcriber

LANGUAGES = [("Українська", "uk"), ("English", "en"), ("Автовизначення", None)]
MODELS = [
    ("tiny — найшвидша", "tiny"),
    ("base — швидка", "base"),
    ("small — баланс (рекомендовано)", "small"),
    ("medium — точніша, повільна", "medium"),
    ("large-v3-turbo — найточніша", "large-v3-turbo"),
]
SOURCES = {
    "mic": ("🎤 Мікрофон", "#3b82f6"),
    "system": ("🔊 Системний звук", "#16a34a"),
}


class Bridge(QObject):
    """Передає події з фонових потоків у GUI-потік (Qt-сигнали потокобезпечні)."""
    text = Signal(str, str, float)
    partial = Signal(str, str)
    status = Signal(str)


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("Екзамен-асистент — розпізнавання мовлення")
        self.resize(820, 620)
        self.settings = QSettings("Knowly", "ExamAssistant")
        self.bridge = Bridge()
        self.bridge.text.connect(self._append_text)
        self.bridge.partial.connect(self._set_partial)
        self.bridge.status.connect(self._set_status)
        self.transcriber: Transcriber | None = None
        self.sources: list[audio.AudioSource] = []
        self.lines: list[str] = []  # чистий текст для копіювання/збереження
        self.partials: dict[str, str] = {}
        self.silent_since: float | None = None

        self._build_ui()
        self._load_devices()
        self._restore_settings()

        self.timer = QTimer(self, interval=50)
        self.timer.timeout.connect(self._tick)
        self.timer.start()

    # ---------- інтерфейс ----------
    def _build_ui(self):
        root = QWidget()
        lay = QVBoxLayout(root)

        grid = QGridLayout()
        self.mic_on = QCheckBox(SOURCES["mic"][0])
        self.mic_combo = QComboBox()
        self.mic_level = self._level_bar()
        self.sys_on = QCheckBox(SOURCES["system"][0])
        self.sys_combo = QComboBox()
        self.sys_level = self._level_bar()
        for row, (chk, combo, lvl) in enumerate(
            [(self.mic_on, self.mic_combo, self.mic_level), (self.sys_on, self.sys_combo, self.sys_level)]
        ):
            grid.addWidget(chk, row, 0)
            grid.addWidget(combo, row, 1)
            grid.addWidget(lvl, row, 2)
        grid.setColumnStretch(1, 1)
        lay.addLayout(grid)

        opts = QHBoxLayout()
        opts.addWidget(QLabel("Мова:"))
        self.lang_combo = QComboBox()
        for label, code in LANGUAGES:
            self.lang_combo.addItem(label, code)
        self.lang_combo.currentIndexChanged.connect(self._language_changed)
        opts.addWidget(self.lang_combo)
        opts.addSpacing(12)
        opts.addWidget(QLabel("Модель:"))
        self.model_combo = QComboBox()
        for label, code in MODELS:
            self.model_combo.addItem(label, code)
        opts.addWidget(self.model_combo)
        opts.addStretch()
        self.start_btn = QPushButton("▶  Почати")
        self.start_btn.setMinimumWidth(130)
        self.start_btn.clicked.connect(self._toggle)
        opts.addWidget(self.start_btn)
        lay.addLayout(opts)

        self.view = QTextBrowser()
        self.view.setFont(QFont("Segoe UI", 11))
        self.view.setPlaceholderText("Тут з'являтиметься розпізнаний текст…")
        lay.addWidget(self.view, 1)

        self.live = QLabel()
        self.live.setWordWrap(True)
        self.live.setTextFormat(Qt.RichText)
        self.live.setStyleSheet("color: #888; font-style: italic; padding: 2px 4px;")
        self.live.hide()
        lay.addWidget(self.live)

        bottom = QHBoxLayout()
        for text, slot in [("Копіювати", self._copy), ("Зберегти…", self._save), ("Очистити", self._clear)]:
            b = QPushButton(text)
            b.clicked.connect(slot)
            bottom.addWidget(b)
        bottom.addStretch()
        self.backlog_lbl = QLabel()
        bottom.addWidget(self.backlog_lbl)
        lay.addLayout(bottom)

        self.setCentralWidget(root)
        self.statusBar().showMessage("Оберіть джерела звуку і натисніть «Почати»")

    @staticmethod
    def _level_bar() -> QProgressBar:
        bar = QProgressBar()
        bar.setRange(0, 100)
        bar.setTextVisible(False)
        bar.setFixedSize(120, 12)
        return bar

    def _load_devices(self):
        try:
            d = audio.list_devices()
        except Exception as e:  # noqa: BLE001
            QMessageBox.critical(self, "Аудіо", f"Не вдалося отримати список пристроїв:\n{e}")
            return
        for combo, items, default in [
            (self.mic_combo, d["mics"], d["default_mic"]),
            (self.sys_combo, d["loops"], d["default_loop"]),
        ]:
            for idx, name in items:
                combo.addItem(name, idx)
            pos = combo.findData(default)
            if pos >= 0:
                combo.setCurrentIndex(pos)
        self.sys_combo.setToolTip("Оберіть пристрій, через який зараз грає звук (колонки чи навушники)")
        if not d["loops"]:
            self.sys_on.setEnabled(False)
            self.sys_on.setToolTip("Не знайдено пристроїв для захоплення системного звуку")

    # ---------- налаштування ----------
    def _restore_settings(self):
        s = self.settings
        self.mic_on.setChecked(s.value("mic_on", True, type=bool))
        self.sys_on.setChecked(s.value("sys_on", True, type=bool) and self.sys_on.isEnabled())
        for combo, key in [(self.mic_combo, "mic_name"), (self.sys_combo, "sys_name")]:
            pos = combo.findText(s.value(key, "", type=str))
            if pos >= 0:
                combo.setCurrentIndex(pos)
        self.lang_combo.setCurrentIndex(s.value("lang", 0, type=int))
        # На GPU — найточніша модель, на CPU — компроміс швидкість/якість
        default_model = self.model_combo.findData("large-v3-turbo" if DEVICE == "cuda" else "small")
        self.model_combo.setCurrentIndex(s.value(f"model_{DEVICE}", default_model, type=int))
        self.statusBar().showMessage(
            "Знайдено відеокарту NVIDIA — розпізнавання на GPU" if DEVICE == "cuda"
            else "Розпізнавання на CPU (GPU не знайдено). Оберіть джерела і натисніть «Почати»"
        )

    def _save_settings(self):
        s = self.settings
        s.setValue("mic_on", self.mic_on.isChecked())
        s.setValue("sys_on", self.sys_on.isChecked())
        s.setValue("mic_name", self.mic_combo.currentText())
        s.setValue("sys_name", self.sys_combo.currentText())
        s.setValue("lang", self.lang_combo.currentIndex())
        s.setValue(f"model_{DEVICE}", self.model_combo.currentIndex())

    # ---------- запуск / зупинка ----------
    def _toggle(self):
        if self.sources:
            self._stop()
        else:
            self._start()

    def _start(self):
        chosen = []
        if self.mic_on.isChecked() and self.mic_combo.count():
            chosen.append(("mic", self.mic_combo.currentData()))
        if self.sys_on.isChecked() and self.sys_combo.count():
            chosen.append(("system", self.sys_combo.currentData()))
        if not chosen:
            QMessageBox.information(self, "Джерела", "Увімкніть мікрофон та/або системний звук.")
            return

        model = self.model_combo.currentData()
        if self.transcriber is None or self.transcriber.model_size != model or not self.transcriber.is_alive():
            if self.transcriber:
                self.transcriber.stop()
            self.transcriber = Transcriber(
                model, self.bridge.text.emit, self.bridge.partial.emit, self.bridge.status.emit
            )
            self.transcriber.start()
        self.transcriber.language = self.lang_combo.currentData()

        for name, idx in chosen:
            src = audio.AudioSource(name, idx, self.transcriber.submit, self.transcriber.submit_partial)
            try:
                src.start()
            except Exception as e:  # noqa: BLE001
                QMessageBox.warning(self, "Аудіо", f"{SOURCES[name][0]}: не вдалося відкрити пристрій\n{e}")
                continue
            self.sources.append(src)
        if not self.sources:
            return

        self._save_settings()
        self._set_controls_running(True)
        if self.transcriber.ready:
            self._set_status("Слухаю…")

    def _stop(self):
        for src in self.sources:
            src.stop()  # остання незавершена фраза теж піде на розпізнавання
        self.sources.clear()
        self.partials.clear()
        self._render_partials()
        self.silent_since = None
        self._set_controls_running(False)
        self._set_status("Зупинено")

    def _set_controls_running(self, running: bool):
        self.start_btn.setText("■  Зупинити" if running else "▶  Почати")
        for w in (self.mic_on, self.mic_combo, self.sys_on, self.sys_combo, self.model_combo):
            w.setEnabled(not running)
        if not running and not self.sys_combo.count():
            self.sys_on.setEnabled(False)

    def _language_changed(self):
        if self.transcriber:
            self.transcriber.language = self.lang_combo.currentData()

    # ---------- оновлення ----------
    def _tick(self):
        levels = {s.name: s.level for s in self.sources}
        # Логарифмічна шкала, щоб тиху мову теж було видно
        for name, bar in (("mic", self.mic_level), ("system", self.sys_level)):
            lvl = levels.get(name, 0.0)
            db = 20 * math.log10(lvl) if lvl > 0 else -60  # -60 дБ … 0 дБ → 0 … 100
            bar.setValue(max(0, min(100, int((db + 60) * 100 / 60))))
        n = self.transcriber.backlog if self.transcriber else 0
        self.backlog_lbl.setText(f"У черзі на розпізнавання: {n}" if n else "")

        # Підказка, якщо системний звук довго мовчить — найчастіше обрано не той пристрій
        if "system" in levels:
            if levels["system"] > 0:
                self.silent_since = None
            elif self.silent_since is None:
                self.silent_since = time.monotonic()
            elif time.monotonic() - self.silent_since > 6:
                self.silent_since = time.monotonic() + 30  # не спамимо підказкою
                self.statusBar().showMessage(
                    f"Системний звук: тиша на «{self.sys_combo.currentText()}». "
                    "Якщо звук грає — зупиніть і оберіть інший пристрій виводу.", 8000
                )

    def _set_partial(self, source: str, text: str):
        if text:
            self.partials[source] = text
        else:
            self.partials.pop(source, None)
        self._render_partials()

    def _render_partials(self):
        if not self.partials:
            self.live.hide()
            return
        self.live.setText("<br>".join(
            f"{html.escape(SOURCES[s][0])}: {html.escape(t)} …" for s, t in self.partials.items()
        ))
        self.live.show()

    def _append_text(self, source: str, text: str, ts: float):
        label, color = SOURCES.get(source, (source, "#888"))
        t = datetime.fromtimestamp(ts).strftime("%H:%M:%S")
        self.lines.append(f"[{t}] {label}: {text}")
        self.view.append(
            f'<p style="margin:4px 0"><span style="color:#888">{t}</span> '
            f'<b style="color:{color}">{html.escape(label)}</b><br>{html.escape(text)}</p>'
        )
        sb = self.view.verticalScrollBar()
        sb.setValue(sb.maximum())

    def _set_status(self, msg: str):
        if msg.startswith("Модель «") and "готова" in msg and self.sources:
            msg += " — слухаю…"
        self.statusBar().showMessage(msg)

    # ---------- дії з текстом ----------
    def _copy(self):
        QApplication.clipboard().setText("\n".join(self.lines))
        self.statusBar().showMessage("Скопійовано в буфер обміну", 2000)

    def _save(self):
        name = f"транскрипт_{datetime.now():%Y-%m-%d_%H-%M}.txt"
        path, _ = QFileDialog.getSaveFileName(self, "Зберегти транскрипт", name, "Текст (*.txt)")
        if path:
            with open(path, "w", encoding="utf-8") as f:
                f.write("\n".join(self.lines))
            self.statusBar().showMessage(f"Збережено: {path}", 4000)

    def _clear(self):
        self.lines.clear()
        self.view.clear()

    def closeEvent(self, event):
        self._save_settings()
        self._stop()
        if self.transcriber:
            self.transcriber.stop()
        super().closeEvent(event)


def run():
    app = QApplication(sys.argv)
    app.setApplicationName("Екзамен-асистент")
    win = MainWindow()
    win.show()
    sys.exit(app.exec())
