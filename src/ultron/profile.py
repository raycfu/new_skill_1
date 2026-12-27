"""The voice profile: a small markdown file that says how Ultron talks.

The brain reads it on EVERY turn (so you can edit it while Ultron is running),
and uses it to decide which emotion tags to put in the text before it goes to
the voice engine (ElevenLabs, or Fish Audio).

The file can start with a short settings block:

    ---
    name: Ultron
    elevenlabs_voice_id: 0123abcd...  (optional, overrides ELEVENLABS_VOICE_ID)
    fish_voice_id: 0123abcd...      (optional, overrides FISH_VOICE_ID, for Fish Audio)
    say_voice: Ralph                (optional, the free macOS fallback voice)
    face: ultron                    (ultron = red, jarvis = calm blue-white)
    ---

So switching to Jarvis is one line in `.env`:
    ULTRON_VOICE_PROFILE=ultron_jarvis_profile.md
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_PROFILE = """Talk in short sentences. Calm, a little sarcastic, a little scary. Always honest."""


@dataclass
class VoiceProfile:
    name: str = "Ultron"
    body: str = DEFAULT_PROFILE
    fish_voice_id: str = ""
    elevenlabs_voice_id: str = ""
    say_voice: str = ""
    face: str = "ultron"
    path: Path | None = None
    meta: dict[str, str] = field(default_factory=dict)


def parse_profile(text: str, path: Path | None = None) -> VoiceProfile:
    meta: dict[str, str] = {}
    body = text.strip()
    if body.startswith("---"):
        parts = body.split("---", 2)
        if len(parts) == 3:
            for line in parts[1].splitlines():
                if ":" in line:
                    k, v = line.split(":", 1)
                    v = v.split("#", 1)[0].strip().strip('"').strip("'")
                    meta[k.strip().lower()] = v
            body = parts[2].strip()
    return VoiceProfile(
        name=meta.get("name") or "Ultron",
        body=body or DEFAULT_PROFILE,
        fish_voice_id=meta.get("fish_voice_id", ""),
        elevenlabs_voice_id=meta.get("elevenlabs_voice_id", ""),
        say_voice=meta.get("say_voice", ""),
        face=(meta.get("face") or "ultron").lower(),
        path=path,
        meta=meta,
    )


def load_profile(path: Path) -> VoiceProfile:
    """Read the profile fresh from disk (called every turn)."""
    try:
        return parse_profile(path.read_text(encoding="utf-8"), path)
    except FileNotFoundError:
        return VoiceProfile(path=path)
