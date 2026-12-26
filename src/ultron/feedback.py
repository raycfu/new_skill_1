"""The feedback loop.

Say "that answer was good" or "that was wrong, my editor is Mia not Max" and
Ultron writes it down (data/feedback.jsonl). Every later answer gets the most
relevant lessons in its instructions, so it gets a little better about you
every day.
"""

from __future__ import annotations

import json
import re
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from .nag import similarity

_GOOD = re.compile(
    r"^\s*(?:that|this|the|your)?\s*(?:last\s+)?(?:answer|one|reply)?\s*(?:was|is)?\s*"
    r"(?:really\s+|very\s+|so\s+)?(?:good|great|perfect|right|correct|spot on|helpful|nice|exactly right)"
    r"(?:\s+(?:answer|one|job|ultron))?\s*[.!]?\s*(?P<note>.*)$",
    re.IGNORECASE,
)
_GOOD_START = re.compile(r"^\s*(?:good answer|great answer|that was (?:good|great|right|perfect|helpful)|"
                         r"that answer was (?:good|great|right|perfect|helpful)|"
                         r"that'?s (?:right|correct|perfect|exactly right))", re.IGNORECASE)
_WRONG = re.compile(
    r"^\s*(?:that|this|the|your)?\s*(?:last\s+)?(?:answer|one|reply)?\s*(?:was|is)\s*"
    r"(?:totally\s+|completely\s+|just\s+)?(?:wrong|bad|incorrect|not right|off|useless|not helpful|a bad answer)"
    r"|^\s*(?:wrong answer|bad answer|that'?s wrong|that'?s not right|no,? that'?s wrong)",
    re.IGNORECASE,
)


def parse_feedback(text: str) -> tuple[str, str] | None:
    """Return ('good'|'wrong', note) if the user is rating the last answer."""
    t = (text or "").strip()
    m = _WRONG.match(t)
    if m:
        note = t[m.end():].strip(" ,.:;-")
        note = re.sub(r"^(?:because|cause|since)\s+", "", note, flags=re.I)
        return "wrong", note
    if _GOOD_START.match(t):
        m2 = _GOOD.match(t)
        note = m2.group("note").strip(" ,.:;-") if m2 else ""
        note = re.sub(r"^(?:because|cause|since)\s+", "", note, flags=re.I)
        return "good", note
    return None


@dataclass
class Feedback:
    verdict: str
    question: str
    answer: str
    note: str
    at: float


class FeedbackLog:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()

    def record(self, verdict: str, question: str, answer: str, note: str = "") -> Feedback:
        fb = Feedback(verdict, question, answer, note, time.time())
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as f:
                f.write(json.dumps(asdict(fb)) + "\n")
        return fb

    def all(self) -> list[Feedback]:
        if not self.path.exists():
            return []
        out = []
        for line in self.path.read_text(encoding="utf-8").splitlines():
            try:
                out.append(Feedback(**json.loads(line)))
            except (ValueError, TypeError):
                continue
        return out

    def lessons(self, question: str, k: int = 5) -> list[str]:
        """Lessons to feed into the next answer: similar past questions first, then recent ones."""
        items = self.all()
        if not items:
            return []
        scored = sorted(items, key=lambda f: (similarity(f.question, question), f.at), reverse=True)
        picked: list[Feedback] = []
        for f in scored:
            if len(picked) >= k:
                break
            if similarity(f.question, question) > 0 or f.note or len(picked) < 2:
                picked.append(f)
        out = []
        for f in picked:
            q = f.question[:120]
            a = f.answer[:160]
            if f.verdict == "wrong":
                out.append(f'You got this WRONG before. Q: "{q}" Your answer: "{a}".'
                           + (f" Correction: {f.note}" if f.note else " Do better."))
            else:
                out.append(f'This answer was GOOD, keep doing this. Q: "{q}" A: "{a}".'
                           + (f" Why: {f.note}" if f.note else ""))
        return out

    def counts(self) -> dict[str, int]:
        items = self.all()
        return {"good": sum(f.verdict == "good" for f in items),
                "wrong": sum(f.verdict == "wrong" for f in items)}
