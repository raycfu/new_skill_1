"""Reminders: "remind me to call Sam at five", "remind me in 10 minutes to stretch".

Saved in data/reminders.json. The Ultron server checks every few seconds,
says the reminder out loud and shows a macOS notification.
"""

from __future__ import annotations

import json
import re
import threading
import uuid
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta
from pathlib import Path

NUMBER_WORDS = {
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7,
    "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "fifteen": 15,
    "twenty": 20, "thirty": 30, "forty": 40, "forty-five": 45, "fortyfive": 45,
    "a": 1, "an": 1, "half an": 30, "a couple of": 2, "a few": 3,
}


def _num(word: str) -> int | None:
    word = word.strip().lower()
    if word.isdigit():
        return int(word)
    return NUMBER_WORDS.get(word)


_CLOCK = re.compile(
    r"\b(?:at\s+)?(?P<h>\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midnight)"
    r"(?:[:.](?P<m>\d{2}))?(?:\s*(?P<ampm>a\.?m\.?|p\.?m\.?|in the morning|in the evening|tonight|in the afternoon))?"
    r"(?:\s+o'?clock)?\b",
    re.IGNORECASE,
)
_IN = re.compile(
    r"\bin\s+(?P<n>\d+|a|an|one|two|three|four|five|ten|fifteen|twenty|thirty|forty|forty-five|half an|a couple of|a few)"
    r"\s+(?P<unit>seconds?|secs?|minutes?|mins?|hours?|hrs?)\b",
    re.IGNORECASE,
)


def parse_when(phrase: str, now: datetime) -> datetime | None:
    """Find a time in a phrase. Returns None if there isn't one."""
    m = _IN.search(phrase)
    if m:
        n = _num(m.group("n")) or 1
        unit = m.group("unit").lower()
        if unit.startswith("s"):
            return now + timedelta(seconds=n)
        if unit.startswith("h"):
            return now + timedelta(hours=n)
        return now + timedelta(minutes=n)

    tomorrow = bool(re.search(r"\btomorrow\b", phrase, re.I))
    for m in _CLOCK.finditer(phrase):
        raw_h = m.group("h").lower()
        # a bare number with no "at", no minutes and no am/pm is probably not a time
        if not (m.group(0).lower().startswith("at") or m.group("m") or m.group("ampm")
                or raw_h in {"noon", "midnight"} or "o'clock" in m.group(0).lower()
                or "oclock" in m.group(0).lower()):
            continue
        if raw_h == "noon":
            h, minute = 12, 0
        elif raw_h == "midnight":
            h, minute = 0, 0
        else:
            h = _num(raw_h)
            if h is None or h > 23:
                continue
            minute = int(m.group("m") or 0)
        ampm = (m.group("ampm") or "").lower().replace(".", "")
        base = now + timedelta(days=1) if tomorrow else now
        if ampm.startswith("p") or ampm in {"in the evening", "tonight", "in the afternoon"}:
            hours = [h % 12 + 12]
        elif ampm.startswith("a") or ampm == "in the morning":
            hours = [h % 12]
        elif h >= 13 or h == 0 or raw_h in {"noon", "midnight"}:
            hours = [h]
        else:
            # "at five": the next five o'clock that hasn't passed. 1 to 6 means pm first.
            hours = [h % 12 + 12, h % 12] if 1 <= h <= 6 else [h % 12, h % 12 + 12]
        candidates = []
        for hh in hours:
            t = base.replace(hour=hh, minute=minute, second=0, microsecond=0)
            if t <= now:
                t += timedelta(days=1)
            candidates.append(t)
        if tomorrow:
            return candidates[0]
        # prefer the first listed option if it's still today, else the first listed one
        # tomorrow ("at five" said at 7 pm means 5 pm tomorrow, not 5 am)
        today = [c for c in candidates if c.date() == now.date()]
        return today[0] if today else candidates[0]
    return None


_REMIND = re.compile(r"^\s*(?:please\s+)?remind me\s+(?P<rest>.+)$", re.IGNORECASE)


def parse_reminder(text: str, now: datetime) -> tuple[str, datetime] | None:
    """'remind me to call Sam at five' -> ('call Sam', today 17:00)."""
    m = _REMIND.match(text.strip().rstrip(".!?"))
    if not m:
        return None
    rest = m.group("rest")
    when = parse_when(rest, now)
    if when is None:
        return None
    what = _IN.sub("", rest)
    what = re.sub(r"\btomorrow\b", "", what, flags=re.I)
    what = _CLOCK.sub(lambda mm: "" if (mm.group(0).lower().startswith("at") or mm.group("m")
                                        or mm.group("ampm") or "clock" in mm.group(0).lower()
                                        or mm.group("h").lower() in {"noon", "midnight"})
                      else mm.group(0), what)
    what = re.sub(r"^\s*(?:to|that|about)\s+", "", what.strip(), flags=re.I)
    what = re.sub(r"\s+(?:to|at|by|on)\s*$", "", what.strip(), flags=re.I)
    what = re.sub(r"\s{2,}", " ", what).strip(" ,.")
    if not what:
        what = "the thing you asked me to remind you about"
    # "remind me to call Sam" -> "call Sam"; also turn "my" into "your" when spoken back
    return what, when


@dataclass
class Reminder:
    id: str
    text: str
    due: str  # ISO time
    done: bool = False


class Reminders:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()
        self.items: list[Reminder] = []
        if path.exists():
            try:
                self.items = [Reminder(**r) for r in json.loads(path.read_text())]
            except (ValueError, TypeError):
                self.items = []

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps([asdict(r) for r in self.items], indent=2))

    def add(self, text: str, due: datetime) -> Reminder:
        with self._lock:
            r = Reminder(uuid.uuid4().hex[:8], text, due.isoformat(timespec="seconds"))
            self.items.append(r)
            self._save()
            return r

    def due(self, now: datetime) -> list[Reminder]:
        """Reminders whose time has come. Marks them done."""
        with self._lock:
            out = [r for r in self.items if not r.done and datetime.fromisoformat(r.due) <= now]
            for r in out:
                r.done = True
            if out:
                self._save()
            return out

    def upcoming(self) -> list[Reminder]:
        return sorted((r for r in self.items if not r.done), key=lambda r: r.due)


def say_time(t: datetime, now: datetime) -> str:
    clock = t.strftime("%-I:%M %p").replace(":00 ", " ")
    if t.date() == now.date():
        return f"at {clock}"
    if t.date() == (now + timedelta(days=1)).date():
        return f"tomorrow at {clock}"
    return t.strftime("on %A at ") + clock
