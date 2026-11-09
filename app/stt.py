"""Розпізнавання мовлення локально через faster-whisper.

- Автоматично використовує відеокарту NVIDIA (CUDA), якщо вона є, інакше — CPU.
- Фінальні фрази мають пріоритет; «живі» (проміжні) результати обробляються,
  лише коли черга фраз порожня, і застарілі просто відкидаються — тож затримка не накопичується.
"""
import ctypes
import os
import queue
import sys
import threading
import time
from pathlib import Path
from typing import Callable

import numpy as np

from .config import settings


def _register_cuda_dlls():
    """CUDA-бібліотеки з pip-пакетів nvidia-* лежать у site-packages/nvidia/*/bin — додаємо їх у пошук DLL."""
    if sys.platform != "win32":
        return
    for base in map(Path, sys.path):
        nv = base / "nvidia"
        if nv.is_dir():
            for bin_dir in nv.glob("*/bin"):
                os.add_dll_directory(str(bin_dir))
                os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ.get("PATH", "")


def detect_device() -> tuple[str, str]:
    """Повертає (device, compute_type). STT_DEVICE=auto|cuda|cpu у .env."""
    want = settings.stt_device
    if want == "cpu":
        return "cpu", settings.stt_compute_type or "int8"
    try:
        import ctranslate2

        _register_cuda_dlls()
        if ctranslate2.get_cuda_device_count() > 0:
            if sys.platform == "win32":
                ctypes.WinDLL("cublas64_12.dll")
                ctypes.WinDLL("cudnn_ops64_9.dll")
            return "cuda", settings.stt_compute_type or "float16"
    except Exception:  # noqa: BLE001 — немає GPU або бібліотек CUDA → працюємо на CPU
        pass
    return "cpu", "int8"


DEVICE, COMPUTE_TYPE = detect_device()


class Transcriber(threading.Thread):
    def __init__(
        self,
        model_size: str,
        on_text: Callable[[str, str, float], None],
        on_partial: Callable[[str, str], None],
        on_status: Callable[[str], None],
    ):
        super().__init__(daemon=True)
        self.model_size = model_size
        self.language: str | None = "uk"  # None = автовизначення
        self.on_text = on_text
        self.on_partial = on_partial
        self.on_status = on_status
        self._finals: queue.Queue = queue.Queue()
        self._partials: dict[str, np.ndarray] = {}
        self._lock = threading.Lock()
        self._stopped = False
        self.ready = False
        # Проміжні результати мають сенс лише на GPU — на CPU вони забирали б час у фінальних
        self.live_enabled = DEVICE == "cuda"

    # --- викликаються з аудіо-потоків ---
    def submit(self, source: str, audio: np.ndarray):
        with self._lock:
            self._partials.pop(source, None)
        self._finals.put((source, audio, time.time()))

    def submit_partial(self, source: str, audio: np.ndarray):
        if self.live_enabled and self.ready:
            with self._lock:
                self._partials[source] = audio  # лишаємо тільки найсвіжіший шматок

    @property
    def backlog(self) -> int:
        return self._finals.qsize()

    def stop(self):
        self._stopped = True
        self._finals.put(None)

    # --- робочий потік ---
    def run(self):
        where = "GPU (CUDA)" if DEVICE == "cuda" else f"CPU ({os.cpu_count()} потоків)"
        self.on_status(f"Завантаження моделі «{self.model_size}» на {where} (перший раз — з інтернету)…")
        try:
            from faster_whisper import WhisperModel

            self.model = WhisperModel(
                self.model_size,
                device=DEVICE,
                compute_type=COMPUTE_TYPE,
                cpu_threads=max(1, (os.cpu_count() or 4) // 2),
            )
            self._transcribe(np.zeros(16000, np.float32), "mic")  # прогрів, щоб перша фраза не гальмувала
        except Exception as e:  # noqa: BLE001
            self.on_status(f"Не вдалося завантажити модель: {e}")
            return
        self.ready = True
        self.on_status(f"Модель «{self.model_size}» готова · {where}")

        while not self._stopped:
            try:
                item = self._finals.get(timeout=0.05)
            except queue.Empty:
                item = False
            if item is None:
                break
            if item:
                source, audio, ts = item
                text = self._safe(audio, source)
                self.on_partial(source, "")
                if text:
                    self.on_text(source, text, ts)
                continue

            with self._lock:
                partial = self._partials.popitem() if self._partials else None
            if partial:
                source, audio = partial
                text = self._safe(audio, source)
                if text and self._finals.empty():  # якщо фраза вже завершилась — проміжний текст застарів
                    self.on_partial(source, text)

    def _safe(self, audio: np.ndarray, source: str) -> str:
        try:
            return self._transcribe(audio, source)
        except Exception as e:  # noqa: BLE001
            self.on_status(f"Помилка розпізнавання: {e}")
            return ""

    def _transcribe(self, audio: np.ndarray, source: str) -> str:
        is_system = source == "system"
        segments, _ = self.model.transcribe(
            audio,
            language=self.language,
            beam_size=1,
            # Мікрофон: фільтр голосу проти шуму кімнати.
            # Системний звук: без фільтра, бо він відкидає мову/спів на фоні музики.
            vad_filter=not is_system,
            condition_on_previous_text=False,
        )
        max_no_speech = 0.85 if is_system else 0.6
        parts = []
        for s in segments:
            text = s.text.strip()
            if s.no_speech_prob > max_no_speech or s.avg_logprob < -1.2:
                continue
            core = _normalize(text)
            if not core or core in _HALLUCINATIONS:
                continue  # лише музичні символи або типова «галюцинація» Whisper на тиші/музиці
            if len(core.split()) <= 1 and s.avg_logprob < -0.5:
                continue  # поодиноке слово з низькою впевненістю — зазвичай шум
            parts.append(text)
        return " ".join(parts).strip()


def _normalize(text: str) -> str:
    return " ".join(text.lower().strip("♪♫ .,!?…-–—*()[]\"'«»").split())


# Фрази, які Whisper часто «чує» в тиші чи музиці (з субтитрів, на яких його навчали)
_HALLUCINATIONS = {
    "thank you", "thanks for watching", "thank you for watching", "thank you so much",
    "please subscribe", "subscribe", "bye", "you", "music", "applause",
    "дякую", "дякую за перегляд", "дякую за увагу", "дякуємо за перегляд", "до побачення",
    "підписуйтесь на канал", "субтитри", "субтитри створено спільнотою amara.org",
    "продовження слідує", "спасибо", "спасибо за просмотр", "продолжение следует",
    "редактор субтитров а.семкин корректор а.егорова",
}
