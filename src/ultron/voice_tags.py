"""Fish Audio emotion tags.

Fish Audio's current models (S2, S2.1 Pro, S3 Pro) read **[bracket]** cues,
for example ``[sarcastic] Oh, you're up.`` or ``Fine. [sighing] I'll wait.``
(docs.fish.audio -> Emotion control). The old S1 model used (parentheses);
S1 retires on December 31, 2026, so Ultron writes brackets only and converts
any old (parenthesis) tag the model slips in.

This module keeps the tags the brain wrote that Fish Audio understands, drops
anything else, and makes a clean copy (no tags) for subtitles and for the
macOS ``say`` fallback.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

EMOTIONS = {
    # basic
    "happy", "sad", "angry", "excited", "calm", "nervous", "confident", "surprised",
    "satisfied", "delighted", "scared", "worried", "upset", "frustrated", "depressed",
    "empathetic", "embarrassed", "disgusted", "moved", "proud", "relaxed", "grateful",
    "curious", "sarcastic",
    # advanced
    "disdainful", "unhappy", "anxious", "hysterical", "indifferent", "uncertain",
    "doubtful", "confused", "disappointed", "regretful", "guilty", "ashamed", "jealous",
    "envious", "hopeful", "optimistic", "pessimistic", "nostalgic", "lonely", "bored",
    "contemptuous", "sympathetic", "compassionate", "determined", "resigned",
}
TONES = {"in a hurry tone", "shouting", "screaming", "whispering", "soft tone", "emphasis"}
SOUNDS = {
    "laughing", "chuckling", "sobbing", "crying loudly", "sighing", "groaning", "panting",
    "gasping", "yawning", "snoring", "clear throat",
}
PAUSES = {"break", "long-break"}
ALLOWED_TAGS = EMOTIONS | TONES | SOUNDS | PAUSES

# Friendly spellings the brain might use -> the official tag.
ALIASES = {
    "whisper": "whispering", "whispers": "whispering", "laugh": "laughing",
    "laughs": "laughing", "chuckle": "chuckling", "sigh": "sighing", "sighs": "sighing",
    "pause": "break", "short pause": "break", "long pause": "long-break",
    "long break": "long-break", "shout": "shouting", "emphasize": "emphasis",
    "serious": "calm", "menacing": "confident", "cold": "indifferent",
    "annoyed": "frustrated", "dry": "sarcastic", "smug": "confident",
}

# Tags that make the face switch to its angry / serious look.
ANGRY_TAGS = {"angry", "frustrated", "disdainful", "contemptuous", "shouting", "screaming",
              "disgusted", "upset"}

_BRACKET = re.compile(r"\[([^\[\]]{1,40})\]")
_PAREN = re.compile(r"\(([a-z][a-z \-]{1,30})\)")
_MARKER = re.compile(r"<<\s*(todo|mood)\s*:\s*(.*?)\s*>>", re.IGNORECASE | re.DOTALL)


def _norm(tag: str) -> str | None:
    t = tag.strip().lower()
    t = ALIASES.get(t, t)
    return t if t in ALLOWED_TAGS else None


@dataclass
class Tagged:
    speech: str  # text for Fish Audio, with valid [tags]
    display: str  # clean text for subtitles / `say`
    tags: list[str]
    todos: list[str]
    mood: str  # "idle" or "angry"


def parse_reply(raw: str, max_tags: int = 4) -> Tagged:
    """Turn the brain's raw reply into speech text, display text, todos and mood."""
    todos: list[str] = []
    mood_hint = ""
    for kind, value in _MARKER.findall(raw or ""):
        if kind.lower() == "todo" and value.strip():
            todos.append(value.strip().rstrip("."))
        elif kind.lower() == "mood":
            mood_hint = value.strip().lower()
    text = _MARKER.sub("", raw or "")
    # strip markdown the speaker would read out loud
    text = re.sub(r"[*_`#>]+", "", text)
    text = re.sub(r"^\s*[-•]\s+", "", text, flags=re.MULTILINE)

    # Old S1 (parentheses) tags -> brackets, but only if they're real tags.
    def paren_to_bracket(m: re.Match[str]) -> str:
        t = _norm(m.group(1))
        return f"[{t}]" if t else m.group(0)

    text = _PAREN.sub(paren_to_bracket, text)

    used: list[str] = []

    def keep(m: re.Match[str]) -> str:
        t = _norm(m.group(1))
        if t is None or len(used) >= max_tags:
            return ""
        used.append(t)
        return f"[{t}]"

    speech = _BRACKET.sub(keep, text)
    speech = re.sub(r"[ \t]+", " ", speech)
    speech = re.sub(r"\s*\n\s*", " ", speech).strip()
    # A laugh tag reads better with a laugh after it (Fish docs).
    speech = re.sub(r"\[laughing\](?!\s*(ha|heh))", "[laughing] Ha.", speech, flags=re.I)
    display = strip_tags(speech)
    angry = mood_hint in {"angry", "serious"} or any(t in ANGRY_TAGS for t in used)
    return Tagged(speech=speech, display=display, tags=used, todos=todos,
                  mood="angry" if angry else "idle")


def strip_tags(text: str) -> str:
    out = _BRACKET.sub("", text or "")
    out = re.sub(r"\bHa\.\s*", "", out) if "[laughing]" in (text or "") else out
    out = re.sub(r"\s+([,.!?])", r"\1", out)
    return re.sub(r"\s{2,}", " ", out).strip()


def for_mac_say(speech: str) -> str:
    """Map pauses and emphasis to macOS `say` commands, drop everything else."""
    out = speech.replace("[long-break]", " \x00slnc 700\x01 ").replace("[break]", " \x00slnc 350\x01 ")
    out = out.replace("[emphasis]", "\x00emph +\x01")
    out = _BRACKET.sub("", out)
    out = out.replace("\x00", "[[").replace("\x01", "]]")
    return re.sub(r"\s{2,}", " ", out).strip()


def tag_guide() -> str:
    """Short tag cheat-sheet that goes into the brain's instructions."""
    return (
        "Emotion tags (Fish Audio, square brackets). Put an emotion tag at the START of a "
        "sentence, a sound or pause tag exactly where it should be heard. Use 1 to 3 tags per "
        "reply, never invent new ones.\n"
        "Emotions: [calm] [sarcastic] [confident] [indifferent] [disdainful] [angry] "
        "[frustrated] [determined] [curious] [disappointed] [contemptuous] [satisfied] [happy]\n"
        "Tones: [whispering] [soft tone] [shouting] [emphasis] (put [emphasis] right before the "
        "word to stress)\n"
        "Sounds and pauses: [laughing] [chuckling] [sighing] [clear throat] [break] [long-break]"
    )
