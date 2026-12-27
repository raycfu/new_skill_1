"""Ultron's voice: ElevenLabs first, Fish Audio as the alternative, macOS `say` offline.

ElevenLabs (https://elevenlabs.io/docs/api-reference/text-to-speech/convert):
    POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128
    xi-api-key: <ELEVENLABS_API_KEY>
    {"text": "[sarcastic] Oh, you're up.", "model_id": "eleven_v4"}
The answer is the raw audio. eleven_v4 / eleven_v3 read [audio tags]:
https://elevenlabs.io/docs/help-center/product/core-capabilities/text-to-speech/how-do-audio-tags-work-with-eleven-v3-and-v4

Fish Audio (docs.fish.audio):
    POST https://api.fish.audio/v1/tts
    Authorization: Bearer <FISH_API_KEY>
    model: s3-pro                (header; the API default)
    {"text": "...", "reference_id": "<voice id from the library>", "format": "mp3"}
The answer is the raw audio.

If the first engine fails (bad key, no internet), the next one speaks:
ElevenLabs -> Fish Audio (if configured) -> macOS `say`.
"""

from __future__ import annotations

import logging
import re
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
ELEVENLABS_TTS_URL = "https://api.elevenlabs.io/v1/text-to-speech/{voice_id}"
ELEVENLABS_OUTPUT_FORMAT = "mp3_44100_128"  # the API default; works on the free plan
_VOICE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


@dataclass
class Speech:
    audio: bytes
    mime: str
    engine: str  # "elevenlabs", "fish", "say" or "none"


class ElevenLabsTTS:
    def __init__(self, api_key: str, voice_id: str, model: str = "eleven_v4",
                 client: httpx.Client | None = None, timeout: float = 20.0,
                 output_format: str = ELEVENLABS_OUTPUT_FORMAT) -> None:
        self._key = api_key
        self.voice_id = voice_id
        self.model = model
        self.output_format = output_format
        self._client = client or httpx.Client(timeout=timeout)

    def __repr__(self) -> str:  # never show the key
        return f"ElevenLabsTTS(voice_id={self.voice_id!r}, model={self.model!r})"

    def synth(self, speech_text: str) -> Speech:
        if not _VOICE_ID.match(self.voice_id or ""):
            raise RuntimeError("ElevenLabs voice id is missing or malformed")
        resp = self._client.post(
            ELEVENLABS_TTS_URL.format(voice_id=self.voice_id),
            params={"output_format": self.output_format},
            headers={"xi-api-key": self._key, "accept": "audio/mpeg"},
            json={"text": voice_tags.for_engine(speech_text, "elevenlabs"), "model_id": self.model},
        )
        if resp.status_code != 200:
            # Error bodies are JSON like {"detail": {"status": "invalid_api_key", ...}}; no secrets in them.
            raise RuntimeError(f"ElevenLabs error {resp.status_code}: {resp.text[:200]}")
        return Speech(resp.content, resp.headers.get("content-type", "audio/mpeg"), "elevenlabs")


class FishAudioTTS:
    def __init__(self, api_key: str, voice_id: str, model: str = "s3-pro",
                 client: httpx.Client | None = None, timeout: float = 20.0) -> None:
        self._key = api_key
        self.voice_id = voice_id
        self.model = model
        self._client = client or httpx.Client(timeout=timeout)

    def __repr__(self) -> str:  # never show the key
        return f"FishAudioTTS(voice_id={self.voice_id!r}, model={self.model!r})"

    def synth(self, speech_text: str) -> Speech:
        resp = self._client.post(
            FISH_TTS_URL,
            headers={"Authorization": f"Bearer {self._key}", "model": self.model},
            json={
                "text": voice_tags.for_engine(speech_text, "fish"),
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

    def __init__(self, voice: str = "Ralph", rate: int = 165, pitch: int = 0,
                 runner: Callable[..., subprocess.CompletedProcess] = subprocess.run) -> None:
        self.voice, self.rate, self._run = voice, rate, runner
        self.pitch = pitch  # [[pbas]] base pitch; lower = deeper and more menacing (classic voices like Ralph)

    @staticmethod
    def available() -> bool:
        return shutil.which("say") is not None

    def synth(self, speech_text: str) -> Speech:
        text = voice_tags.for_mac_say(speech_text)
        if self.pitch:
            text = f"[[pbas {int(self.pitch)}]] {text}"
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
    """Speaks with the first engine that works.

    Order: the preferred engine first (ElevenLabs by default), then the other cloud
    engine if it is configured, then the macOS `say` voice (offline, free).
    """

    def __init__(self, fish: FishAudioTTS | None, say: MacSayTTS | None,
                 elevenlabs: ElevenLabsTTS | None = None, *, prefer: str = "auto") -> None:
        self.fish, self.say, self.elevenlabs = fish, say, elevenlabs
        self.prefer = prefer
        self.last_engine = "none"

    def order(self) -> list[str]:
        """Engines to try, in order (only the ones that are set up)."""
        if self.prefer == "say":
            return ["say"] if self.say else []
        cloud = ["elevenlabs", "fish"]
        if self.prefer == "fish":
            cloud = ["fish", "elevenlabs"]
        out = [name for name in cloud if getattr(self, name) is not None]
        return out + (["say"] if self.say else [])

    @property
    def primary(self) -> str:
        order = self.order()
        return order[0] if order else "none"

    def speak(self, speech_text: str, *, voice_id: str = "", say_voice: str = "",
              elevenlabs_voice_id: str = "") -> Speech:
        """``voice_id`` is the Fish Audio voice (kept for older callers)."""
        if not speech_text.strip():
            return Speech(b"", "audio/wav", "none")
        for name in self.order():
            if name == "say":
                if say_voice:
                    self.say.voice = say_voice  # type: ignore[union-attr]
                try:
                    out = self.say.synth(speech_text)  # type: ignore[union-attr]
                    self.last_engine = "say"
                    return out
                except Exception as exc:  # pragma: no cover - depends on the OS
                    log.warning("macOS say failed: %s", exc)
                continue
            engine = getattr(self, name)
            wanted = elevenlabs_voice_id if name == "elevenlabs" else voice_id
            if wanted:
                engine.voice_id = wanted
            if not engine.voice_id:
                log.warning("%s has a key but no voice id, skipping it", _LABEL[name])
                continue
            try:
                out = engine.synth(speech_text)
                self.last_engine = name
                return out
            except Exception as exc:
                log.warning("%s unavailable, trying the next voice: %s", _LABEL[name], str(exc)[:120])
        self.last_engine = "none"
        return Speech(b"", "audio/wav", "none")


_LABEL = {"elevenlabs": "ElevenLabs", "fish": "Fish Audio", "say": "macOS say"}


def voice_from_settings(settings) -> Voice:  # type: ignore[no-untyped-def]
    # A key without a voice id still makes an engine: the profile can supply the id later.
    eleven = None
    if settings.elevenlabs_api_key:
        eleven = ElevenLabsTTS(settings.elevenlabs_api_key, settings.elevenlabs_voice_id,
                               settings.elevenlabs_model)
    fish = None
    if settings.fish_api_key:
        fish = FishAudioTTS(settings.fish_api_key, settings.fish_voice_id, settings.fish_model)
    say = (MacSayTTS(settings.say_voice, rate=settings.say_rate, pitch=settings.say_pitch)
           if MacSayTTS.available() else None)
    return Voice(fish, say, eleven, prefer=settings.voice_engine)
