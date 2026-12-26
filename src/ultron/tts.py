"""Ultron's voice: Fish Audio first, the free macOS `say` voice as a backup.

Fish Audio (docs.fish.audio):
    POST https://api.fish.audio/v1/tts
    Authorization: Bearer <FISH_API_KEY>
    model: s3-pro                (header; the API default)
    {"text": "...", "reference_id": "<voice id from the library>", "format": "mp3"}
The answer is the raw audio.
"""

from __future__ import annotations

import logging
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import httpx

from . import voice_tags

log = logging.getLogger(__name__)

FISH_TTS_URL = "https://api.fish.audio/v1/tts"


@dataclass
class Speech:
    audio: bytes
    mime: str
    engine: str  # "fish" or "say" or "none"


class FishAudioTTS:
    def __init__(self, api_key: str, voice_id: str, model: str = "s3-pro",
                 client: httpx.Client | None = None, timeout: float = 20.0) -> None:
        self._key = api_key
        self.voice_id = voice_id
        self.model = model
        self._client = client or httpx.Client(timeout=timeout)

    def synth(self, speech_text: str) -> Speech:
        resp = self._client.post(
            FISH_TTS_URL,
            headers={"Authorization": f"Bearer {self._key}", "model": self.model},
            json={
                "text": speech_text,
                "reference_id": self.voice_id,
                "format": "mp3",
                "latency": "balanced",
                "normalize": True,
            },
        )
        if resp.status_code != 200:
            # Error bodies are JSON like {"status": 401, "message": "Invalid Token"}; no secrets in them.
            raise RuntimeError(f"Fish Audio error {resp.status_code}: {resp.text[:200]}")
        return Speech(resp.content, resp.headers.get("content-type", "audio/mpeg"), "fish")


class MacSayTTS:
    """The built-in macOS voice. Free, offline, a bit robotic (which suits Ultron)."""

    def __init__(self, voice: str = "Ralph", rate: int = 165,
                 runner: Callable[..., subprocess.CompletedProcess] = subprocess.run) -> None:
        self.voice, self.rate, self._run = voice, rate, runner

    @staticmethod
    def available() -> bool:
        return shutil.which("say") is not None

    def synth(self, speech_text: str) -> Speech:
        text = voice_tags.for_mac_say(speech_text)
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "ultron.wav"
            cmd = ["say", "-v", self.voice, "-r", str(self.rate), "-o", str(out),
                   "--file-format=WAVE", "--data-format=LEI16@22050", text]
            res = self._run(cmd, capture_output=True, timeout=60)
            if res.returncode != 0 and self.voice:
                # voice not installed: use the system default voice
                cmd = ["say", "-r", str(self.rate), "-o", str(out), "--file-format=WAVE",
                       "--data-format=LEI16@22050", text]
                res = self._run(cmd, capture_output=True, timeout=60)
            if res.returncode != 0 or not out.exists():
                raise RuntimeError("macOS say failed")
            return Speech(out.read_bytes(), "audio/wav", "say")


class Voice:
    """Fish Audio when there's a key, `say` when there isn't (or when Fish fails, e.g. offline)."""

    def __init__(self, fish: FishAudioTTS | None, say: MacSayTTS | None) -> None:
        self.fish, self.say = fish, say
        self.last_engine = "none"

    @property
    def primary(self) -> str:
        return "fish" if self.fish else ("say" if self.say else "none")

    def speak(self, speech_text: str, *, voice_id: str = "", say_voice: str = "") -> Speech:
        if not speech_text.strip():
            return Speech(b"", "audio/wav", "none")
        if self.fish and (voice_id or self.fish.voice_id):
            try:
                if voice_id:
                    self.fish.voice_id = voice_id
                out = self.fish.synth(speech_text)
                self.last_engine = "fish"
                return out
            except Exception as exc:
                log.warning("Fish Audio unavailable, using the macOS voice: %s", str(exc)[:120])
        if self.say:
            if say_voice:
                self.say.voice = say_voice
            try:
                out = self.say.synth(speech_text)
                self.last_engine = "say"
                return out
            except Exception as exc:  # pragma: no cover - depends on the OS
                log.warning("macOS say failed: %s", exc)
        self.last_engine = "none"
        return Speech(b"", "audio/wav", "none")


def voice_from_settings(settings) -> Voice:  # type: ignore[no-untyped-def]
    fish = None
    if settings.fish_api_key and settings.fish_voice_id:
        fish = FishAudioTTS(settings.fish_api_key, settings.fish_voice_id, settings.fish_model)
    elif settings.fish_api_key:
        # key without a voice id: we can still use a voice id from the profile later
        fish = FishAudioTTS(settings.fish_api_key, "", settings.fish_model)
    say = MacSayTTS(settings.say_voice) if MacSayTTS.available() else None
    return Voice(fish, say)
