"""The morning brief: the top 3 things for today, then the nag list.

The facts (calendar, unanswered email, open tasks) are collected here, in code,
so the brain can't make them up. The brain only gets to phrase them in Ultron's
voice. If no brain is available, a plain template is used.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime

from .calendar_ics import Event, say_event
from .gmail import Mail
from .nag import Task

log = logging.getLogger(__name__)


@dataclass
class BriefFacts:
    now: datetime
    events: list[Event] = field(default_factory=list)
    unread: list[Mail] = field(default_factory=list)
    client_senders: set[str] = field(default_factory=set)
    open_tasks: list[Task] = field(default_factory=list)
    nag: list[Task] = field(default_factory=list)
    missing: list[str] = field(default_factory=list)  # what we couldn't check

    def client_mail(self) -> list[Mail]:
        return [m for m in self.unread
                if any(c and (c in m.sender.lower() or c in m.sender_name.lower())
                       for c in self.client_senders)]


def _weekday(dt: datetime | None, now: datetime) -> str:
    if not dt:
        return ""
    local = dt.astimezone(now.tzinfo) if now.tzinfo else dt.replace(tzinfo=None)
    days = (now.date() - local.date()).days
    if days <= 0:
        return "today"
    if days == 1:
        return "yesterday"
    return dt.strftime("%A")


def top_three(f: BriefFacts) -> list[str]:
    """Pick today's top 3, most time-critical first."""
    items: list[str] = []
    now = f.now
    upcoming = [e for e in f.events if not e.all_day and e.end > now]
    if upcoming:
        items.append(say_event(upcoming[0], now))
    if f.unread:
        clients = f.client_mail()
        pool = clients or f.unread
        oldest = min((m for m in pool if m.date), key=lambda m: m.date, default=None)  # type: ignore[arg-type, return-value]
        label = "client emails" if clients else "unread emails"
        n = len(pool)
        since = f" you haven't answered since {_weekday(oldest.date, now)}" if oldest and oldest.age_days(now) >= 1 else ""
        items.append(f"{n} {label if n != 1 else label[:-1]}{since}"
                     + (f", oldest from {oldest.sender_name}" if oldest else ""))
    nag_ids = {t.id for t in f.nag}
    for t in sorted(f.open_tasks, key=lambda t: t.created):
        if len(items) >= 3:
            break
        if t.id not in nag_ids:
            items.append(t.text)
    for t in f.nag:
        if len(items) >= 3:
            break
        items.append(t.text)
    return items[:3]


def facts_text(f: BriefFacts) -> str:
    lines = [f"Now: {f.now.strftime('%A %-d %B, %-I:%M %p')}"]
    top = top_three(f)
    lines.append("TOP 3 FOR TODAY:")
    lines += [f"{i}. {t}" for i, t in enumerate(top, 1)] or ["(nothing urgent found)"]
    if f.nag:
        lines.append("NAG LIST (told them, they ignored it 3+ days, call these out every morning):")
        lines += [f"- {t.text} (ignored {t.days_open(f.now.date())} days)" for t in f.nag]
    if f.events:
        lines.append("Calendar today: " + "; ".join(say_event(e, f.now) for e in f.events[:6]))
    if f.missing:
        lines.append("Could not check: " + ", ".join(f.missing))
    return "\n".join(lines)


def template_brief(f: BriefFacts) -> str:
    """The brief without any AI (used if no brain is reachable)."""
    top = top_three(f)
    today = f.now.date()
    nag_days = {t.text: t.days_open(today) for t in f.nag}
    parts: list[str] = []
    if top:
        ords = ["First", "Second", "Third"]
        said = []
        for i, t in enumerate(top):
            extra = f", which you've ignored for {nag_days[t]} days" if t in nag_days else ""
            said.append(f"{ords[i]}, {t}{extra}.")
        parts.append("[calm] Here's today. " + " ".join(said))
    else:
        parts.append("[sarcastic] Nothing on your list today. Either you're done, or you're hiding things from me.")
    rest = [t for t in f.nag if t.text not in top]
    if rest:
        names = "; ".join(f"{t.text}, {t.days_open(today)} days" for t in rest[:4])
        parts.append(f"[disdainful] And the things you keep ignoring: {names}. "
                     "[break] Do them, or tell me to drop them.")
    elif f.nag:
        parts.append("[disdainful] Do the ignored one today, or tell me to drop it.")
    return " ".join(parts)


BRIEF_INSTRUCTIONS = (
    "Write the MORNING BRIEF to be spoken out loud. Use ONLY the facts below, never invent any.\n"
    "1. Say the top 3 things for today in order (First, Second, Third). One short sentence each.\n"
    "2. If there is a NAG LIST, call out EVERY item on it by name with how many days it has been "
    "ignored. Don't be nice about it. Tell them to do it today or tell you to drop it.\n"
    "3. End with one short line in character.\n"
    "Max 8 short sentences. No lists, no markdown, no emojis."
)
