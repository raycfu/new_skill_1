"""Ultron's ears. Everything here runs on your own computer.

* Speech-to-text is Whisper (faster-whisper), running locally on the CPU.
  The model is downloaded once (about 140 MB for base.en) and then works offline.
* The wake word "Ultron" is checked on that local transcript. There is no
  ready-made offline "Ultron" detector, so like Open Ultron we let a local
  Whisper listen for the word (with "Ultron" given as a hotword) and accept the
  usual mishearings ("Altron", "Ultra on", "Iron tron"...).

The face app records your voice, cuts it into short bursts when you stop
talking, and posts each burst here. Nothing about listening goes to the cloud.
"""

from __future__ import annotations

import io
import logging
import os
import re
import threading
import wave
from dataclasses import dataclass
from pathlib import Path

import numpy as np

log = logging.getLogger(__name__)

SAMPLE_RATE = 16000

# Words Whisper writes when it hears "Ultron".
_ULTRON_SOUNDS = (
    r"ultron's|ultron|ultrons|ultr[oó]n|ultran|ultrin|ultren|altron|alltron|all tron|ul tron|"
    r"ultra on|ultraon|ultra-on|iron ?tron|old ron|al tron|oltron|ultra|ultre|altrin|ultro"
)
_PREFIX = r"^\W*(?:(?:hey|hi|hello|okay|ok|yo|so|oh|um|uh|and|alright|right)\W+){0,2}"


def _wake_regex(wake_word: str) -> re.Pattern[str]:
    sounds = _ULTRON_SOUNDS if wake_word == "ultron" else re.escape(wake_word)
    return re.compile(_PREFIX + r"(?:" + sounds + r")\b[\W]*", re.IGNORECASE)


@dataclass
class Heard:
    transcript: str
    woke: bool
    command: str


def split_wake(transcript: str, wake_word: str = "ultron") -> Heard:
    """Did the burst start with the wake word? If so, what came after it?

    "Ultron, open Spotify" -> woke, "open Spotify"
    "Hey Ultron."          -> woke, "" (Ultron will listen for the next burst)
    "ultraviolet light"    -> not woken
    "I told Ultron hi"     -> not woken (the name must come first)
    """
    text = (transcript or "").strip()
    m = _wake_regex(wake_word).match(text)
    if not m:
        return Heard(text, False, "")
    command = text[m.end():].strip(" ,.!?-")
    return Heard(text, True, command)


def wav_to_float32(data: bytes) -> np.ndarray:
    """Read a 16-bit mono WAV (what the face app sends) into float32 at 16 kHz."""
    with wave.open(io.BytesIO(data)) as w:
        rate, channels, width = w.getframerate(), w.getnchannels(), w.getsampwidth()
        frames = w.readframes(w.getnframes())
    if width != 2:
        raise ValueError("expected 16-bit audio")
    audio = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    if rate != SAMPLE_RATE and len(audio):
        # simple linear resample, fine for speech
        n = int(len(audio) * SAMPLE_RATE / rate)
        audio = np.interp(np.linspace(0, len(audio) - 1, n), np.arange(len(audio)), audio)
        audio = audio.astype(np.float32)
    return audio


def float32_to_wav(audio: np.ndarray, rate: int = SAMPLE_RATE) -> bytes:
    pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return buf.getvalue()


class LocalEars:
    """faster-whisper on the CPU. Loads the model the first time it's needed."""

    def __init__(self, model: str = "base.en", download_dir: Path | None = None,
                 wake_word: str = "ultron") -> None:
        self.model_name = model
        self.download_dir = download_dir
        self.wake_word = wake_word
        self.log_heard = False  # ULTRON_LOG_HEARD=1: write what it heard to data/ultron.log (to debug the wake word)
        self._model = None
        self._lock = threading.Lock()

    def _load(self):  # type: ignore[no-untyped-def]
        with self._lock:
            if self._model is None:
                from faster_whisper import WhisperModel

                kw = dict(device="cpu", compute_type="int8",
                          download_root=str(self.download_dir) if self.download_dir else None)
                try:
                    # Already downloaded? Load it without touching the internet at all
                    # (on bad Wi-Fi the online check alone can hang for a minute).
                    self._model = WhisperModel(self.model_name, local_files_only=True, **kw)
                except Exception:
                    self._model = WhisperModel(self.model_name, **kw)
            return self._model

    def ready(self) -> bool:
        return self._model is not None

    def warm_up(self) -> None:
        self.transcribe(np.zeros(SAMPLE_RATE // 2, dtype=np.float32))

    def transcribe(self, audio: np.ndarray) -> str:
        if audio.size < SAMPLE_RATE // 4:
            return ""
        model = self._load()
        # a little silence in front helps Whisper catch the first word ("Ultron")
        audio = np.concatenate([np.zeros(SAMPLE_RATE // 4, dtype=np.float32), audio.astype(np.float32)])
        segments, _ = model.transcribe(
            audio,
            language="en",
            beam_size=1,
            vad_filter=False,  # the face app already cut out the silence
            hotwords="Ultron",
            without_timestamps=True,
            condition_on_previous_text=False,
        )
        return " ".join(s.text.strip() for s in segments).strip()

    def hear(self, wav_bytes: bytes) -> Heard:
        audio = wav_to_float32(wav_bytes)
        text = self.transcribe(audio)
        heard = split_wake(text, self.wake_word)
        if self.log_heard or os.environ.get("ULTRON_LOG_HEARD") == "1":
            log.info("heard %r woke=%s", text[:80], heard.woke)
        if heard.woke or not text or audio.size < SAMPLE_RATE:
            return heard
        # Whisper sometimes drops a name at the very start of a sentence.
        # Listen to just the first second on its own to double-check.
        first = self.transcribe(audio[: int(SAMPLE_RATE * 1.1)])
        if split_wake(first, self.wake_word).woke:
            return Heard(text, True, split_wake(text, self.wake_word).command or text.strip(" ,.!?"))
        return heard
