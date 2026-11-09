"""Захоплення звуку: мікрофон і системний звук (WASAPI loopback, Windows).

Кожне джерело перетворює звук у 16 кГц моно і ріже його на фрази за паузами
(простий енергетичний детектор мовлення). Готова фраза передається в on_segment.
"""
import time
from collections import deque
from typing import Callable

import numpy as np
import pyaudiowpatch as pyaudio

SAMPLE_RATE = 16000  # частота, яку очікує Whisper


def list_devices() -> dict:
    """Повертає мікрофони та loopback-пристрої (системний звук) з типовими індексами."""
    p = pyaudio.PyAudio()
    try:
        wasapi = p.get_host_api_info_by_type(pyaudio.paWASAPI)
        mics, loops = [], []
        for i in range(p.get_device_count()):
            d = p.get_device_info_by_index(i)
            if d["hostApi"] != wasapi["index"]:
                continue
            if d.get("isLoopbackDevice"):
                loops.append((d["index"], d["name"].replace(" [Loopback]", "")))
            elif d["maxInputChannels"] > 0:
                mics.append((d["index"], d["name"]))

        default_mic = wasapi.get("defaultInputDevice", -1)
        default_loop = loops[0][0] if loops else None
        if wasapi.get("defaultOutputDevice", -1) >= 0:
            out_name = p.get_device_info_by_index(wasapi["defaultOutputDevice"])["name"]
            default_loop = next((i for i, n in loops if n.startswith(out_name)), default_loop)
        return {"mics": mics, "default_mic": default_mic, "loops": loops, "default_loop": default_loop}
    finally:
        p.terminate()


def _to_16k(x: np.ndarray, rate: int) -> np.ndarray:
    if rate == SAMPLE_RATE or x.size == 0:
        return x
    n_out = int(round(x.size * SAMPLE_RATE / rate))
    return np.interp(np.linspace(0, x.size, n_out, endpoint=False), np.arange(x.size), x).astype(np.float32)


class Segmenter:
    """Ділить потік на фрази: початок — гучність вище порогу, кінець — пауза."""

    FRAME = 480  # 30 мс при 16 кГц

    def __init__(
        self,
        emit: Callable[[np.ndarray], None],
        emit_partial: Callable[[np.ndarray], None] | None = None,
        silence_end=0.6,
        max_len=12.0,
        min_speech=0.3,
        pre_roll=0.3,
        partial_every=0.7,
        adaptive=True,
    ):
        fps = SAMPLE_RATE / self.FRAME
        # adaptive=True — для мікрофона (поріг підлаштовується під шум кімнати).
        # Для системного звуку шуму немає, а музика безперервна: адаптивний поріг «звик» би до неї
        # і перестав чути, тому там фіксований поріг.
        self.adaptive = adaptive
        self.emit = emit
        self.emit_partial = emit_partial
        self.partial_frames = int(partial_every * fps)
        self.end_frames = int(silence_end * fps)
        self.max_frames = int(max_len * fps)
        self.min_voiced = int(min_speech * fps)
        self.pre = deque(maxlen=int(pre_roll * fps))
        self.pending = np.zeros(0, np.float32)
        self.noise = 0.003
        self._reset()

    def _reset(self):
        self.in_speech = False
        self.frames: list[np.ndarray] = []
        self.silent = 0
        self.voiced = 0
        self.since_partial = 0

    def feed(self, x: np.ndarray):
        self.pending = np.concatenate([self.pending, x])
        n = self.pending.size // self.FRAME
        for i in range(n):
            self._frame(self.pending[i * self.FRAME:(i + 1) * self.FRAME])
        self.pending = self.pending[n * self.FRAME:]

    def _frame(self, f: np.ndarray):
        rms = float(np.sqrt(np.mean(f * f)))
        is_voice = rms > (max(0.006, self.noise * 3) if self.adaptive else 0.003)
        # Рівень фону адаптується: швидко вниз у тиші, повільно вгору при постійному шумі
        self.noise = 0.95 * self.noise + 0.05 * rms if not is_voice else 0.999 * self.noise + 0.001 * rms

        if not self.in_speech:
            self.pre.append(f)
            if is_voice:
                self.in_speech = True
                self.frames = list(self.pre)
                self.pre.clear()
                self.voiced, self.silent = 1, 0
            return

        self.frames.append(f)
        if is_voice:
            self.voiced += 1
            self.silent = 0
        else:
            self.silent += 1
        if self.silent >= self.end_frames or len(self.frames) >= self.max_frames:
            self.flush()
            return
        self.since_partial += 1
        if self.emit_partial and self.since_partial >= self.partial_frames and self.voiced >= self.min_voiced:
            self.since_partial = 0
            self.emit_partial(np.concatenate(self.frames))

    def flush(self):
        if self.in_speech and self.voiced >= self.min_voiced:
            self.emit(np.concatenate(self.frames))
        self._reset()


class AudioSource:
    """Один пристрій захоплення (мікрофон або loopback)."""

    def __init__(
        self,
        name: str,
        device_index: int,
        on_segment: Callable[[str, np.ndarray], None],
        on_partial: Callable[[str, np.ndarray], None] | None = None,
    ):
        self.name = name
        self.device_index = device_index
        self.segmenter = Segmenter(
            lambda a: on_segment(name, a),
            (lambda a: on_partial(name, a)) if on_partial else None,
            adaptive=(name != "system"),
        )
        self._level = 0.0
        self._level_time = 0.0
        self._pa = None
        self._stream = None

    @property
    def level(self) -> float:
        # Loopback не шле даних, коли нічого не грає — тоді показуємо тишу
        return self._level if time.monotonic() - self._level_time < 0.3 else 0.0

    def start(self):
        self._pa = pyaudio.PyAudio()
        dev = self._pa.get_device_info_by_index(self.device_index)
        self.channels = max(1, int(dev["maxInputChannels"]))
        self.rate = int(dev["defaultSampleRate"])
        self._stream = self._pa.open(
            format=pyaudio.paInt16,
            channels=self.channels,
            rate=self.rate,
            input=True,
            input_device_index=self.device_index,
            frames_per_buffer=int(self.rate * 0.05),
            stream_callback=self._callback,
        )

    def _callback(self, data, frame_count, time_info, status):
        x = np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0
        if self.channels > 1:
            x = x.reshape(-1, self.channels).mean(axis=1)
        x = _to_16k(x, self.rate)
        if x.size:
            self._level = float(np.sqrt(np.mean(x * x)))
            self._level_time = time.monotonic()
            self.segmenter.feed(x)
        return (None, pyaudio.paContinue)

    def stop(self):
        try:
            if self._stream:
                self._stream.stop_stream()
                self._stream.close()
        finally:
            if self._pa:
                self._pa.terminate()
            self._stream = self._pa = None
            self.segmenter.flush()
