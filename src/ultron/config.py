"""Settings for Ultron, read from the `.env` file in the ultron folder.

Secrets (API keys, the Gmail app password) live only in `.env`, which is
git-ignored. They are never printed: every secret field is hidden from
``repr`` and :func:`redact` scrubs them out of any text before it is logged.
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field, fields
from pathlib import Path
from typing import Mapping

from dotenv import dotenv_values

# The ultron folder: <root>/src/ultron/config.py -> <root>
PROJECT_ROOT = Path(__file__).resolve().parents[2]

DEFAULT_CLOUD_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b"
DEFAULT_LOCAL_MODEL = "qwen3-vl:2b-instruct"
DEFAULT_FISH_MODEL = "s3-pro"
# ElevenLabs model that reads [audio tags]. "Eleven v4 and Eleven v3 support audio tags.
# We recommend Eleven v4." (eleven_v3 works too, set ELEVENLABS_MODEL=eleven_v3):
# https://elevenlabs.io/docs/help-center/product/core-capabilities/text-to-speech/how-do-audio-tags-work-with-eleven-v3-and-v4
DEFAULT_ELEVENLABS_MODEL = "eleven_v4"
VOICE_ENGINES = ("auto", "elevenlabs", "fish", "say")

_TRUE = {"1", "true", "yes", "on", "y"}
_FALSE = {"0", "false", "no", "off", "n"}


def _as_bool(value: str | None, default: bool) -> bool:
    if value is None or value.strip() == "":
        return default
    v = value.strip().lower()
    if v in _TRUE:
        return True
    if v in _FALSE:
        return False
    return default


def _clean(value: str | None) -> str:
    """Strip whitespace and surrounding quotes; treat placeholders as empty."""
    if value is None:
        return ""
    v = value.strip().strip('"').strip("'").strip()
    if v.lower() in {"", "paste-your-key-here", "your-key-here", "changeme", "xxx"}:
        return ""
    return v


def _int(v: str, default: int) -> int:
    try:
        return int(str(v).strip())
    except (TypeError, ValueError):
        return default


@dataclass(frozen=True)
class Settings:
    """Everything Ultron needs to know, in one place."""

    root: Path
    data_dir: Path

    # Fast cloud brain (NVIDIA Nemotron on build.nvidia.com, free key with limits)
    nvidia_api_key: str = field(default="", repr=False)
    nvidia_host: str = "https://integrate.api.nvidia.com"
    cloud_model: str = DEFAULT_CLOUD_MODEL
    cloud_timeout: float = 10.0

    # Private brain (small model on this Mac, through Ollama)
    ollama_host: str = "http://127.0.0.1:11434"
    local_model: str = DEFAULT_LOCAL_MODEL
    vision_model: str = DEFAULT_LOCAL_MODEL

    # Voice out: ElevenLabs first, Fish Audio as the alternative, macOS `say` offline
    voice_engine_choice: str = "auto"  # ULTRON_VOICE_ENGINE: auto | elevenlabs | fish | say
    elevenlabs_api_key: str = field(default="", repr=False)
    elevenlabs_voice_id: str = ""
    elevenlabs_model: str = DEFAULT_ELEVENLABS_MODEL
    fish_api_key: str = field(default="", repr=False)
    fish_voice_id: str = ""
    fish_model: str = DEFAULT_FISH_MODEL
    say_voice: str = "Ralph"
    say_rate: int = 150
    log_heard: bool = False
    say_pitch: int = 22
    voice_profile: str = "voice_profile.md"

    # Voice in (all local)
    wake_word: str = "ultron"
    whisper_model: str = "base.en"

    # Hands
    gmail_address: str = ""
    gmail_app_password: str = field(default="", repr=False)
    calendar_ics_url: str = field(default="", repr=False)
    ask_before_acting: bool = True

    # Misc
    user_name: str = "boss"
    port: int = 8765

    @property
    def has_cloud_brain(self) -> bool:
        return bool(self.nvidia_api_key)

    @property
    def has_fish(self) -> bool:
        return bool(self.fish_api_key and self.fish_voice_id)

    @property
    def has_elevenlabs(self) -> bool:
        return bool(self.elevenlabs_api_key and self.elevenlabs_voice_id)

    @property
    def voice_engine(self) -> str:
        """The engine Ultron speaks with first: "elevenlabs", "fish" or "say".

        ``auto`` (the default) picks ElevenLabs if its key is set, else Fish Audio if
        its key is set, else the macOS voice. An engine named in ULTRON_VOICE_ENGINE
        whose key is missing falls back to the same order.
        """
        choice = self.voice_engine_choice
        if choice == "say":
            return "say"
        if choice == "elevenlabs" and self.elevenlabs_api_key:
            return "elevenlabs"
        if choice == "fish" and self.fish_api_key:
            return "fish"
        if self.elevenlabs_api_key:
            return "elevenlabs"
        if self.fish_api_key:
            return "fish"
        return "say"

    @property
    def has_gmail(self) -> bool:
        return bool(self.gmail_address and self.gmail_app_password)

    @property
    def has_calendar(self) -> bool:
        return bool(self.calendar_ics_url)

    @property
    def voice_profile_path(self) -> Path:
        p = Path(self.voice_profile)
        return p if p.is_absolute() else self.root / p

    def secrets(self) -> list[str]:
        """Every secret value currently set (used by :func:`redact`)."""
        out = []
        for f in fields(self):
            if f.repr is False:
                v = getattr(self, f.name)
                if isinstance(v, str) and len(v) >= 4:
                    out.append(v)
        return out


def load_settings(
    root: Path | None = None,
    env: Mapping[str, str] | None = None,
    env_file: Path | None = None,
) -> Settings:
    """Read settings from ``<root>/.env`` with real environment variables on top.

    ``env`` replaces ``os.environ`` (tests pass a dict so nothing leaks in).
    """
    root = Path(root or os.environ.get("ULTRON_ROOT") or PROJECT_ROOT).resolve()
    file_values: dict[str, str | None] = {}
    env_path = env_file or root / ".env"
    if env_path.exists():
        file_values = dict(dotenv_values(env_path))
    live = dict(os.environ if env is None else env)
    merged: dict[str, str] = {k: v for k, v in file_values.items() if v is not None}
    merged.update(live)

    def get(name: str, default: str = "") -> str:
        v = _clean(merged.get(name))
        return v if v else default

    data_dir = Path(get("ULTRON_DATA_DIR", str(root / "data")))
    local_model = get("ULTRON_LOCAL_MODEL", DEFAULT_LOCAL_MODEL)
    try:
        port = int(get("ULTRON_PORT", "8765"))
    except ValueError:
        port = 8765
    engine = get("ULTRON_VOICE_ENGINE", "auto").lower()
    if engine not in VOICE_ENGINES:
        engine = "auto"
    try:
        cloud_timeout = max(2.0, float(get("ULTRON_CLOUD_TIMEOUT", "10")))
    except ValueError:
        cloud_timeout = 10.0
    return Settings(
        root=root,
        data_dir=data_dir,
        nvidia_api_key=get("NVIDIA_API_KEY"),
        nvidia_host=get("NVIDIA_HOST", "https://integrate.api.nvidia.com").rstrip("/"),
        cloud_model=get("ULTRON_CLOUD_MODEL", DEFAULT_CLOUD_MODEL),
        cloud_timeout=cloud_timeout,
        ollama_host=get("OLLAMA_HOST", "http://127.0.0.1:11434"),
        local_model=local_model,
        vision_model=get("ULTRON_VISION_MODEL", local_model),
        voice_engine_choice=engine,
        elevenlabs_api_key=get("ELEVENLABS_API_KEY"),
        elevenlabs_voice_id=get("ELEVENLABS_VOICE_ID"),
        elevenlabs_model=get("ELEVENLABS_MODEL", DEFAULT_ELEVENLABS_MODEL),
        fish_api_key=get("FISH_API_KEY"),
        fish_voice_id=get("FISH_VOICE_ID"),
        fish_model=get("FISH_MODEL", DEFAULT_FISH_MODEL),
        say_voice=get("ULTRON_SAY_VOICE", "Ralph"),
        say_rate=_int(get("ULTRON_SAY_RATE", "150"), 150),
        log_heard=get("ULTRON_LOG_HEARD", "") == "1",
        say_pitch=_int(get("ULTRON_SAY_PITCH", "22"), 22),
        voice_profile=get("ULTRON_VOICE_PROFILE", "voice_profile.md"),
        wake_word=get("ULTRON_WAKE_WORD", "ultron").lower(),
        whisper_model=get("ULTRON_WHISPER_MODEL", "base.en"),
        gmail_address=get("GMAIL_ADDRESS"),
        gmail_app_password=get("GMAIL_APP_PASSWORD").replace(" ", ""),
        calendar_ics_url=get("GOOGLE_CALENDAR_ICS"),
        ask_before_acting=_as_bool(merged.get("ULTRON_ASK_BEFORE_ACTING"), True),
        user_name=get("ULTRON_USER_NAME", "boss"),
        port=port,
    )


def redact(text: str, settings: Settings) -> str:
    """Replace every secret value in ``text`` with ``****``."""
    for secret in settings.secrets():
        text = text.replace(secret, "****")
    return text


class RedactingFilter(logging.Filter):
    """Logging filter that scrubs secrets from every log line."""

    def __init__(self, settings: Settings) -> None:
        super().__init__()
        self._settings = settings

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
        except Exception:  # pragma: no cover - malformed record
            return True
        clean = redact(msg, self._settings)
        if clean != msg:
            record.msg = clean
            record.args = ()
        return True


def setup_logging(settings: Settings, level: int = logging.INFO) -> None:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    handler = logging.FileHandler(settings.data_dir / "ultron.log", encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    handler.addFilter(RedactingFilter(settings))
    console = logging.StreamHandler()
    console.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
    console.addFilter(RedactingFilter(settings))
    root = logging.getLogger()
    root.handlers[:] = [handler, console]
    root.setLevel(level)
    # httpx logs full URLs at INFO; keep it quiet.
    logging.getLogger("httpx").setLevel(logging.WARNING)
