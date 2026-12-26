"""Google Calendar, read-only, through your calendar's secret iCal link.

Google Calendar > Settings > (your calendar) > Integrate calendar >
"Secret address in iCal format". Put it in .env as GOOGLE_CALENDAR_ICS.
Treat that link like a password: anyone with it can read your calendar.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Callable

import httpx
import icalendar
import recurring_ical_events


@dataclass
class Event:
    title: str
    start: datetime
    end: datetime
    all_day: bool
    location: str = ""


def _to_local(value: date | datetime, tz) -> tuple[datetime, bool]:  # type: ignore[no-untyped-def]
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=tz)
        return value.astimezone(tz), False
    return datetime.combine(value, time.min, tzinfo=tz), True


def events_between(ics_text: str, start: datetime, end: datetime) -> list[Event]:
    cal = icalendar.Calendar.from_ical(ics_text)
    tz = start.tzinfo
    out: list[Event] = []
    for comp in recurring_ical_events.of(cal).between(start, end):
        s, all_day = _to_local(comp.get("DTSTART").dt, tz)
        e_raw = comp.get("DTEND")
        e = _to_local(e_raw.dt, tz)[0] if e_raw else s + timedelta(hours=1)
        out.append(Event(str(comp.get("SUMMARY", "Busy")), s, e, all_day,
                         str(comp.get("LOCATION", "") or "")))
    return sorted(out, key=lambda ev: (not ev.all_day, ev.start))


class GoogleCalendar:
    def __init__(self, ics_url: str, fetch: Callable[[str], str] | None = None) -> None:
        self._url = ics_url
        self._fetch = fetch or (lambda url: httpx.get(url, timeout=15, follow_redirects=True).text)

    def __repr__(self) -> str:  # the URL is a secret
        return "GoogleCalendar(****)"

    def today(self, now: datetime) -> list[Event]:
        now = now if now.tzinfo else now.astimezone()
        start = now.replace(hour=0, minute=0, second=0, microsecond=0)
        return events_between(self._fetch(self._url), start, start + timedelta(days=1))

    def next_today(self, now: datetime) -> list[Event]:
        """What's still coming up today (timed events that haven't ended)."""
        now = now if now.tzinfo else now.astimezone()
        return [e for e in self.today(now) if not e.all_day and e.end > now]


def say_event(e: Event, now: datetime) -> str:
    if e.all_day:
        return f"{e.title} (all day)"
    clock = e.start.strftime("%-I:%M %p").replace(":00 ", " ")
    mins = int((e.start - now).total_seconds() // 60)
    if 0 <= mins < 60:
        return f"{e.title} in {mins} minutes, at {clock}"
    if mins < 0:
        return f"{e.title}, happening now"
    return f"{e.title} at {clock}"
