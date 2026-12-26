"""Ultron's brain, sorted into departments.

    data/brain/clients.md    who pays you, who owes you, deals, leads
    data/brain/content.md    videos, posts, ideas, what performed
    data/brain/money.md      revenue, costs, invoices, Stripe numbers
    data/brain/team.md       people, roles, who's doing what
    data/brain/personal.md   you: health, family, habits, everything else

You can write these files yourself, or let Claude write them from your
Google Drive (see BRAIN_PROMPT.md). When you ask something, Ultron works out
which department the question belongs to and only reads that one, so the
answer is focused ("what should my next YouTube video be?" -> content).
"""

from __future__ import annotations

import math
import re
import threading
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Iterable

DEPARTMENTS = ("clients", "content", "money", "team", "personal")

KEYWORDS: dict[str, tuple[str, ...]] = {
    "clients": ("client", "clients", "customer", "customers", "lead", "leads", "deal", "deals",
                "prospect", "booking", "bookings", "call", "calls", "proposal", "contract",
                "churn", "onboard", "onboarding", "follow up", "follow-up", "owe", "owes",
                "account", "accounts", "crm", "pipeline", "sales"),
    "content": ("video", "videos", "youtube", "instagram", "reel", "reels", "tiktok", "post",
                "posts", "content", "thumbnail", "thumbnails", "script", "scripts", "hook",
                "hooks", "views", "subscribers", "channel", "newsletter", "idea", "ideas",
                "audience", "edit", "editor", "upload", "shorts", "title", "titles"),
    "money": ("money", "revenue", "income", "profit", "cost", "costs", "expense", "expenses",
              "invoice", "invoices", "paid", "pay", "pays", "paying", "payment", "payments", "stripe", "price",
              "pricing", "mrr", "cash", "burn", "budget", "tax", "taxes", "refund", "sales",
              "earn", "earned", "spend", "spent", "$", "dollars", "subscription"),
    "team": ("team", "employee", "employees", "hire", "hiring", "contractor", "contractors",
             "editor", "assistant", "manager", "va", "staff", "role", "roles", "meeting",
             "standup", "who is", "who's", "freelancer", "salary", "payroll"),
    "personal": ("gym", "health", "sleep", "family", "mom", "dad", "wife", "husband",
                 "girlfriend", "boyfriend", "friend", "birthday", "workout", "diet", "doctor",
                 "habit", "habits", "me", "my life", "weekend", "trip", "vacation", "hobby"),
}

_WORD = re.compile(r"[a-z0-9$']+")
_STOP = {"the", "a", "an", "and", "or", "of", "to", "in", "is", "it", "my", "i", "me", "for",
         "on", "what", "should", "be", "do", "does", "with", "that", "this", "are", "was",
         "how", "much", "many", "next", "who", "why", "when", "can", "you", "your", "about"}


def words(text: str) -> list[str]:
    return _WORD.findall((text or "").lower())


def department_scores(text: str) -> dict[str, float]:
    low = " " + (text or "").lower() + " "
    toks = set(words(text))
    scores: dict[str, float] = {}
    for dept, keys in KEYWORDS.items():
        s = 0.0
        for k in keys:
            if " " in k or not k.isalnum():
                if k in low:
                    s += 1.5
            elif k in toks:
                s += 1.0
        scores[dept] = s
    return scores


def route(question: str, top: int = 1) -> list[str]:
    """Which department(s) should answer this question?"""
    scores = department_scores(question)
    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    best = ranked[0][1]
    if best <= 0:
        return ["personal"]
    picked = [d for d, s in ranked[:max(1, top)] if s > 0 and s >= best * 0.75]
    return picked or [ranked[0][0]]


@dataclass
class Note:
    department: str
    text: str


def _chunks(markdown: str) -> list[str]:
    """Split a department file into small notes (paragraphs and bullet points)."""
    out: list[str] = []
    heading = ""
    for block in re.split(r"\n\s*\n", markdown):
        lines = [ln.rstrip() for ln in block.strip().splitlines() if ln.strip()]
        if not lines:
            continue
        if lines[0].startswith("#"):
            heading = lines[0].lstrip("# ").strip()
            lines = lines[1:]
        if lines and all(re.match(r"^\s*([-*+]|\d+\.)\s+", ln) for ln in lines):
            for ln in lines:
                item = re.sub(r"^\s*([-*+]|\d+\.)\s+", "", ln).strip()
                out.append(f"{heading}: {item}" if heading else item)
        elif lines:
            para = " ".join(lines)
            out.append(f"{heading}: {para}" if heading else para)
    return [c for c in out if len(c) > 2]


class Brain:
    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self._lock = threading.Lock()

    def path(self, dept: str) -> Path:
        return self.folder / f"{dept}.md"

    def ensure(self) -> None:
        self.folder.mkdir(parents=True, exist_ok=True)
        for d in DEPARTMENTS:
            p = self.path(d)
            if not p.exists():
                p.write_text(f"# {d.title()}\n\n", encoding="utf-8")

    def notes(self, dept: str) -> list[str]:
        p = self.path(dept)
        if not p.exists():
            return []
        return _chunks(p.read_text(encoding="utf-8"))

    def remember(self, fact: str, dept: str | None = None, today: date | None = None) -> str:
        """Save a fact into the right department. Returns the department."""
        fact = fact.strip().rstrip(".")
        dept = dept if dept in DEPARTMENTS else route(fact)[0]
        with self._lock:
            self.ensure()
            stamp = (today or date.today()).isoformat()
            with self.path(dept).open("a", encoding="utf-8") as f:
                f.write(f"- {fact} ({stamp})\n")
        return dept

    def search(self, question: str, depts: Iterable[str], k: int = 6) -> list[Note]:
        """Best-matching notes, only from the given departments."""
        q = [w for w in words(question) if w not in _STOP]
        notes = [Note(d, t) for d in depts for t in self.notes(d)]
        if not notes:
            return []
        if not q:
            return notes[-k:]
        df: dict[str, int] = {}
        toks = [set(words(n.text)) for n in notes]
        for ts in toks:
            for w in ts:
                df[w] = df.get(w, 0) + 1
        n = len(notes)
        scored = []
        for i, (note, ts) in enumerate(zip(notes, toks)):
            s = sum(math.log(1 + n / df[w]) for w in q if w in ts)
            s += i * 1e-6  # newer notes win ties
            scored.append((s, note))
        scored.sort(key=lambda x: x[0], reverse=True)
        hits = [nt for s, nt in scored[:k] if s >= 0.01]
        # always give the model *something* from the department to stand on
        return hits or [nt for _, nt in scored[:min(k, 3)]]

    def stats(self) -> dict[str, int]:
        return {d: len(self.notes(d)) for d in DEPARTMENTS}

    def import_text(self, text: str, source: str = "") -> dict[str, int]:
        """Sort a document into departments, paragraph by paragraph."""
        counts = {d: 0 for d in DEPARTMENTS}
        self.ensure()
        with self._lock:
            for chunk in _chunks(text):
                dept = route(chunk)[0]
                with self.path(dept).open("a", encoding="utf-8") as f:
                    f.write(f"- {chunk}" + (f" (from {source})" if source else "") + "\n")
                counts[dept] += 1
        return counts

    def import_folder(self, folder: Path) -> dict[str, int]:
        total = {d: 0 for d in DEPARTMENTS}
        for p in sorted(folder.rglob("*")):
            if p.suffix.lower() in {".md", ".txt", ".csv"} and p.is_file():
                for d, c in self.import_text(p.read_text(encoding="utf-8", errors="ignore"),
                                             p.name).items():
                    total[d] += c
        return total
