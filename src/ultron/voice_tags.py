"""Emotion tags for Ultron's voice: ElevenLabs first, Fish Audio as the alternative.

ElevenLabs (the default engine) reads **[bracket] audio tags** such as
``[sarcastic] Oh, you're up.`` or ``Fine. [sighs] I'll wait.``. Audio tags work
with the ``eleven_v4`` and ``eleven_v3`` models ("Eleven v4 and Eleven v3 support
audio tags. We recommend Eleven v4. ... specifying model ID eleven_v4 or
eleven_v3"; ``eleven_v4_turbo`` supports them too):
    https://elevenlabs.io/docs/help-center/product/core-capabilities/text-to-speech/how-do-audio-tags-work-with-eleven-v3-and-v4
The tag list there is "a guide", not a closed set; documented examples include
[laughs] [laughs harder] [starts laughing] [wheezing] [whispers] [sighs] [exhales]
[sarcastic] [curious] [excited] [crying] [snorts] [mischievously] [chuckles]
[clears throat] [shouting] [angry] [short pause] [long pause]. v3/v4 ignore SSML
breaks, so pauses are tags or ellipses:
    https://elevenlabs.io/docs/best-practices/prompting/eleven-v3

Fish Audio's current models (S2, S2.1 Pro, S3 Pro) also read [bracket] cues, with
their own names ([whispering], [laughing], [break]) (docs.fish.audio -> Emotion
control). The old S1 model used (parentheses); S1 retires on December 31, 2026,
so Ultron writes brackets only and converts any old (parenthesis) tag.

This module keeps the tags the brain wrote that the voice engine understands,
translates between the ElevenLabs and Fish spellings (so a fallback from one to
the other still sounds right), drops anything else, and makes a clean copy (no
tags) for subtitles and for the macOS ``say`` fallback.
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

FISH_TAGS = ALLOWED_TAGS  # Fish Audio's set (the name ALLOWED_TAGS is kept for older code)

# ElevenLabs v3/v4 audio tags Ultron uses. Plain-English emotions (Fish's EMOTIONS)
# work as ElevenLabs directions too: the docs say to "infer similar, contextually
# appropriate audio tags" beyond the examples.
ELEVENLABS_DIRECTIONS = {
    "calm", "sarcastic", "confident", "curious", "excited", "angry", "frustrated",
    "annoyed", "disappointed", "determined", "satisfied", "happy", "sad", "serious",
    "cold", "menacing", "mischievously", "crying", "nervous", "surprised", "tired",
    "thoughtful", "impressed", "whispers", "shouting", "softly",
}
ELEVENLABS_SOUNDS = {
    "laughs", "laughs harder", "starts laughing", "wheezing", "chuckles", "sighs",
    "exhales", "snorts", "clears throat", "gasps", "gulps", "swallows",
}
ELEVENLABS_PAUSES = {"short pause", "long pause", "pauses"}
ELEVENLABS_TAGS = EMOTIONS | ELEVENLABS_DIRECTIONS | ELEVENLABS_SOUNDS | ELEVENLABS_PAUSES

# Fish spelling (and friendly spellings) -> the ElevenLabs tag.
ELEVENLABS_ALIASES = {
    "whispering": "whispers", "whisper": "whispers", "soft tone": "softly",
    "laughing": "laughs", "laugh": "laughs", "chuckling": "chuckles", "chuckle": "chuckles",
    "sighing": "sighs", "sigh": "sighs", "clear throat": "clears throat",
    "gasping": "gasps", "gasp": "gasps", "shout": "shouting", "shouts": "shouting",
    "screaming": "shouting", "crying loudly": "crying", "sobbing": "crying",
    "break": "short pause", "pause": "short pause", "long-break": "long pause",
    "long break": "long pause", "dry": "sarcastic", "smug": "confident",
}

# ElevenLabs spelling -> the Fish tag (used when ElevenLabs is down and Fish speaks).
FISH_FROM_ELEVENLABS = {
    "laughs harder": "laughing", "starts laughing": "laughing", "wheezing": "laughing",
    "exhales": "sighing", "clears throat": "clear throat", "gasps": "gasping",
    "crying": "crying loudly", "softly": "soft tone", "pauses": "break",
    "short pause": "break", "long pause": "long-break", "shouts": "shouting",
    "mischievously": "confident", "tired": "resigned", "thoughtful": "calm",
    "impressed": "satisfied",
}

ENGINES = ("elevenlabs", "fish")

# Tags that make the face switch to its angry / serious look.
ANGRY_TAGS = {"angry", "frustrated", "disdainful", "contemptuous", "shouting", "screaming",
              "disgusted", "upset", "annoyed", "menacing"}

_BRACKET = re.compile(r"\[([^\[\]]{1,40})\]")
_PAREN = re.compile(r"\(([a-z][a-z \-]{1,30})\)")
_MARKER = re.compile(r"<<\s*(todo|mood)\s*:\s*(.*?)\s*>>", re.IGNORECASE | re.DOTALL)


def _norm(tag: str, engine: str | None = None) -> str | None:
    """The tag in ``engine``'s spelling, or None when that engine can't use it.

    ``engine=None`` keeps a tag either engine knows (Fish spelling where both have
    one); it is turned into the right spelling when the line is spoken.
    """
    t = re.sub(r"\s+", " ", tag.strip().lower())
    if engine == "elevenlabs":
        t = ELEVENLABS_ALIASES.get(t, t)
        return t if t in ELEVENLABS_TAGS else None
    fish = FISH_FROM_ELEVENLABS.get(t) or ALIASES.get(t, t)
    if fish in ALLOWED_TAGS:
        return fish
    if engine is None and t in ELEVENLABS_TAGS:
        return t
    return None


@dataclass
class Tagged:
    speech: str  # text for the voice engine, with valid [tags]
    display: str  # clean text for subtitles / `say`
    tags: list[str]
    todos: list[str]
    mood: str  # "idle" or "angry"


def parse_reply(raw: str, max_tags: int = 4, engine: str | None = None) -> Tagged:
    """Turn the brain's raw reply into speech text, display text, todos and mood.

    ``engine`` ("elevenlabs" or "fish") keeps only that engine's tags, in its
    spelling. Left out, tags either engine knows are kept and each engine's
    synth() converts them with :func:`for_engine`.
    """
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
        t = _norm(m.group(1), engine)
        return f"[{t}]" if t else m.group(0)

    text = _PAREN.sub(paren_to_bracket, text)

    used: list[str] = []

    def keep(m: re.Match[str]) -> str:
        t = _norm(m.group(1), engine)
        if t is None or len(used) >= max_tags:
            return ""
        used.append(t)
        return f"[{t}]"

    speech = _BRACKET.sub(keep, text)
    speech = re.sub(r"[ \t]+", " ", speech)
    speech = re.sub(r"\s*\n\s*", " ", speech).strip()
    # A Fish laugh tag reads better with a laugh after it (Fish docs).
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


def for_engine(speech: str, engine: str) -> str:
    """Rewrite the tags in ``speech`` for ``engine``; tags it can't use are dropped."""
    if engine not in ENGINES:
        return strip_tags(speech)

    def conv(m: re.Match[str]) -> str:
        t = _norm(m.group(1), engine)
        return f"[{t}]" if t else ""

    out = _BRACKET.sub(conv, speech or "")
    if engine == "elevenlabs":
        # ElevenLabs laughs on its own; the "Ha." added for Fish isn't needed.
        out = re.sub(r"\[laughs\]\s*Ha\.\s*", "[laughs] ", out)
    elif "[laughing]" in out:
        out = re.sub(r"\[laughing\](?!\s*(ha|heh))", "[laughing] Ha.", out, flags=re.I)
    out = re.sub(r"\s+([,.!?])", r"\1", out)
    return re.sub(r"\s{2,}", " ", out).strip()


def for_mac_say(speech: str) -> str:
    """Map pauses and emphasis to macOS `say` commands, drop everything else."""
    out = speech.replace("[long-break]", " \x00slnc 700\x01 ").replace("[break]", " \x00slnc 350\x01 ")
    out = out.replace("[long pause]", " \x00slnc 700\x01 ").replace("[short pause]", " \x00slnc 350\x01 ")
    out = out.replace("[pauses]", " \x00slnc 350\x01 ")
    out = out.replace("[emphasis]", "\x00emph +\x01")
    out = _BRACKET.sub("", out)
    out = out.replace("\x00", "[[").replace("\x01", "]]")
    return re.sub(r"\s{2,}", " ", out).strip()


def tag_guide(engine: str = "elevenlabs") -> str:
    """Short tag cheat-sheet that goes into the brain's instructions.

    ElevenLabs tags by default; Fish Audio's set when Fish is the voice engine.
    """
    if engine == "fish":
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
    return (
        "Emotion tags (ElevenLabs audio tags, square brackets). Put an emotion tag at the START "
        "of a sentence, a sound or pause tag exactly where it should be heard. Use 1 to 3 tags "
        "per reply, never invent new ones.\n"
        "Emotions: [calm] [sarcastic] [confident] [serious] [cold] [menacing] [angry] "
        "[frustrated] [annoyed] [determined] [curious] [disappointed] [satisfied] [excited]\n"
        "Delivery: [whispers] [softly] [shouting]\n"
        "Sounds and pauses: [laughs] [chuckles] [sighs] [exhales] [clears throat] "
        "[short pause] [long pause] (an ellipsis ... also makes a pause)"
    )
