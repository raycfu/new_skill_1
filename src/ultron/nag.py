"""The nag list: every single thing Ultron told you to do that you didn't do.

* Whenever Ultron tells you to do something, it goes on the list.
* Say "I did the thumbnail" / "done with the invoices" to tick it off,
  or "drop the gym thing" to take it off for good.
* Anything still open for 3 days in a row gets called out in EVERY morning
  brief until you do it or drop it.

Saved in data/tasks.json.
"""

from __future__ import annotations

import json
import re
import threading
import uuid
from dataclasses import asdict, dataclass, field
from datetime import date
from pathlib import Path

from .memory import _STOP, words

NAG_AFTER_DAYS = 3


@dataclass
class Task:
    id: str
    text: str
    created: str  # ISO date
    source: str = "ultron"
    status: str = "open"  # open | done | dropped
    closed: str = ""
    mentioned: list[str] = field(default_factory=list)  # days it came up in a brief

    def days_open(self, today: date) -> int:
        """Days it has been on the list, counting today (made today = 1)."""
        return (today - date.fromisoformat(self.created)).days + 1


def _key(text: str) -> set[str]:
    return {w for w in words(text) if w not in _STOP and len(w) > 2}


def similarity(a: str, b: str) -> float:
    ka, kb = _key(a), _key(b)
    if not ka or not kb:
        return 0.0
    return len(ka & kb) / min(len(ka), len(kb))


_DONE = re.compile(
    r"^\s*(?:ok(?:ay)?\W+)?(?:i\s+(?:just\s+|already\s+|finally\s+)?(?:did|finished|completed|sent|made|paid|"
    r"answered|wrote|went to|called|emailed|uploaded|posted|fixed)|i'?ve\s+(?:done|finished|sent|made|"
    r"paid|answered|called)|(?:i'?m\s+)?done\s+with|mark|tick off|cross off|finished)\s+(?P<what>.+?)"
    r"(?:\s+(?:as\s+)?(?:done|complete|completed|off the list))?\s*[.!]?$",
    re.IGNORECASE,
)
_DROP = re.compile(
    r"^\s*(?:drop|forget(?:\s+about)?|remove|stop (?:nagging|bugging) me about|"
    r"take off(?: the list)?|i'?m not (?:going to|gonna) do)\s+(?P<what>.+?)\s*[.!]?$",
    re.IGNORECASE,
)


def parse_done(text: str) -> str | None:
    m = _DONE.match(text or "")
    return m.group("what") if m else None


def parse_drop(text: str) -> str | None:
    m = _DROP.match(text or "")
    if not m:
        return None
    what = re.sub(r"\s+(?:from|off) (?:the|my) list$", "", m.group("what"), flags=re.I)
    return what


class TaskBook:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()
        self.tasks: list[Task] = []
        if path.exists():
            try:
                self.tasks = [Task(**t) for t in json.loads(path.read_text())]
            except (ValueError, TypeError):
                self.tasks = []

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps([asdict(t) for t in self.tasks], indent=2))

    def open(self) -> list[Task]:
        return [t for t in self.tasks if t.status == "open"]

    def add(self, text: str, today: date, source: str = "ultron") -> Task:
        text = text.strip().rstrip(".")
        with self._lock:
            for t in self.open():
                if similarity(t.text, text) >= 0.75:
                    return t  # already on the list
            task = Task(uuid.uuid4().hex[:8], text, today.isoformat(), source)
            self.tasks.append(task)
            self._save()
            return task

    def find(self, what: str) -> Task | None:
        best, best_s = None, 0.0
        for t in self.open():
            s = similarity(t.text, what)
            if s > best_s:
                best, best_s = t, s
        return best if best_s >= 0.5 else None

    def close(self, what: str, status: str, today: date) -> Task | None:
        with self._lock:
            t = self.find(what)
            if t:
                t.status, t.closed = status, today.isoformat()
                self._save()
            return t

    def nag_list(self, today: date) -> list[Task]:
        """Open for 3+ days: these get called out every morning."""
        return sorted((t for t in self.open() if t.days_open(today) >= NAG_AFTER_DAYS),
                      key=lambda t: t.days_open(today), reverse=True)

    def mark_mentioned(self, tasks: list[Task], today: date) -> None:
        with self._lock:
            for t in tasks:
                if today.isoformat() not in t.mentioned:
                    t.mentioned.append(today.isoformat())
            self._save()
