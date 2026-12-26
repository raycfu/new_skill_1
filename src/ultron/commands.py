"""Instant commands. No AI involved, so they're almost instant.

"open Spotify", "close Slack", "turn the volume down", "volume 30", "mute",
"pause the music", "next song", "remind me to call Sam at five",
"what time is it", "lock my screen", and the risky ones that go through the
approval gate: "shut down", "restart", "empty the trash".

Several can be chained: "open Spotify and turn the volume down".
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Callable

from .approval import ApprovalGate, Risk
from .mac import Mac
from .reminders import Reminders, parse_reminder, say_time

APP_ALIASES = {
    "chrome": "Google Chrome", "google chrome": "Google Chrome", "vs code": "Visual Studio Code",
    "vscode": "Visual Studio Code", "code": "Visual Studio Code", "zoom": "zoom.us",
    "whatsapp": "WhatsApp", "spotify": "Spotify", "slack": "Slack", "notion": "Notion",
    "safari": "Safari", "finder": "Finder", "terminal": "Terminal", "notes": "Notes",
    "mail": "Mail", "messages": "Messages", "calendar": "Calendar", "music": "Music",
    "apple music": "Music", "facetime": "FaceTime", "discord": "Discord", "figma": "Figma",
    "obsidian": "Obsidian", "claude": "Claude", "chatgpt": "ChatGPT", "photos": "Photos",
    "settings": "System Settings", "system settings": "System Settings", "arc": "Arc",
    "capcut": "CapCut", "final cut": "Final Cut Pro", "telegram": "Telegram",
    "reminders": "Reminders", "maps": "Maps", "app store": "App Store", "youtube": "YouTube",
}
WEBSITES = {"youtube": "https://youtube.com", "gmail": "https://mail.google.com",
            "google": "https://google.com", "x": "https://x.com", "twitter": "https://x.com"}

STEP = 15


@dataclass
class InstantResult:
    say: str
    actions: list[str] = field(default_factory=list)
    needs_approval: bool = False
    mood: str = "idle"


def app_name(spoken: str) -> str:
    s = spoken.strip().strip(".!?,").lower()
    s = re.sub(r"^(the|my)\s+", "", s)
    s = re.sub(r"\s+(?:please|for me|now|right now)$", "", s)
    s = re.sub(r"\s+(app|application)$", "", s)
    if s in APP_ALIASES:
        return APP_ALIASES[s]
    return " ".join(w if w.isupper() else w.capitalize() for w in s.split())


_NOT_APPS = {"delete", "remove", "send", "buy", "order", "shut", "restart", "empty", "turn",
             "set", "tell", "reply", "email", "write", "move", "erase", "format", "run", "kill"}


def _looks_like_app(part: str) -> bool:
    """'Slack' in 'open Spotify and Slack' is an app; 'delete everything' isn't."""
    w = part.strip().split()
    return 0 < len(w) <= 3 and w[0].lower() not in _NOT_APPS


_SPLIT = re.compile(r"\s*(?:,\s*)?\b(?:and then|and also|and|then)\b\s*", re.IGNORECASE)


class InstantCommands:
    def __init__(self, mac: Mac, reminders: Reminders, gate: ApprovalGate,
                 clock: Callable[[], datetime] = datetime.now) -> None:
        self.mac, self.reminders, self.gate, self.clock = mac, reminders, gate, clock

    def handle(self, text: str) -> InstantResult | None:
        """Run the command if it's an instant one, else return None (the AI handles it)."""
        text = text.strip()
        if not text:
            return None
        whole = self._one(text)
        if whole is not None:
            return whole
        parts = [p for p in _SPLIT.split(text) if p.strip()]
        if len(parts) < 2:
            return None
        # "open Spotify and Slack" -> "open Spotify", "open Slack"
        fixed: list[str] = []
        for p in parts:
            if self._match(p) is None and fixed and _looks_like_app(p):
                verb = fixed[-1].split()[0].lower()
                if verb in {"open", "launch", "close", "quit"}:
                    p = f"{verb} {p}"
            fixed.append(p)
        parts = fixed
        # every part must be an instant command, else let the AI handle the whole thing
        plans = [self._match(p) for p in parts]
        if any(p is None for p in plans):
            return None
        results = [self._one(p) for p in parts]
        says = [r.say for r in results if r and r.say]
        acts = [a for r in results if r for a in r.actions]
        return InstantResult(" ".join(says), acts,
                             needs_approval=any(r.needs_approval for r in results if r))

    # -- matching ------------------------------------------------------
    _PATTERNS: list[tuple[str, re.Pattern[str]]] = [
        ("remind", re.compile(r"^(?:please\s+)?remind me\b", re.I)),
        ("open", re.compile(r"^(?:please\s+)?(?:open|launch|start|fire up|pull up)\s+(?P<app>.+)$", re.I)),
        ("quit", re.compile(r"^(?:please\s+)?(?:close|quit|kill|exit)\s+(?P<app>.+)$", re.I)),
        ("vol_down", re.compile(r"^(?:please\s+)?(?:turn|bring|put)\s+(?:the\s+)?(?:volume|sound|music)\s+down\b.*$|^(?:turn it down|volume down|lower the volume|quieter|softer)\b.*$", re.I)),
        ("vol_up", re.compile(r"^(?:please\s+)?(?:turn|bring|put)\s+(?:the\s+)?(?:volume|sound|music)\s+up\b.*$|^(?:turn it up|volume up|raise the volume|louder)\b.*$", re.I)),
        ("vol_set", re.compile(r"^(?:set\s+)?(?:the\s+)?volume\s+(?:to\s+)?(?P<n>\d{1,3})\s*(?:%|percent)?$", re.I)),
        ("mute", re.compile(r"^(?:mute|mute the (?:sound|volume|audio)|be quiet)$", re.I)),
        ("unmute", re.compile(r"^(?:unmute|unmute the (?:sound|volume|audio))$", re.I)),
        ("pause", re.compile(r"^(?:pause|stop)\s+(?:the\s+)?(?:music|song|spotify)$|^pause$", re.I)),
        ("play", re.compile(r"^(?:play|resume)\s+(?:the\s+)?(?:music|song|spotify)$|^(?:resume|play music)$", re.I)),
        ("next", re.compile(r"^(?:next|skip)(?:\s+(?:song|track|this))?$|^skip (?:the )?song$", re.I)),
        ("prev", re.compile(r"^(?:previous|last|go back)(?:\s+(?:song|track))$", re.I)),
        ("time", re.compile(r"^what(?:'s| is) the time$|^what time is it$", re.I)),
        ("date", re.compile(r"^what(?:'s| is) (?:the )?(?:date|day)(?: today)?$|^what day is it$", re.I)),
        ("lock", re.compile(r"^lock (?:my |the )?(?:screen|computer|mac)$", re.I)),
        ("shutdown", re.compile(r"^(?:please\s+)?(?:shut ?down|turn off|power off)(?:\s+(?:my|the)\s+(?:computer|mac|laptop))?$", re.I)),
        ("restart", re.compile(r"^(?:please\s+)?(?:restart|reboot)(?:\s+(?:my|the)\s+(?:computer|mac|laptop))?$", re.I)),
        ("trash", re.compile(r"^(?:please\s+)?empty (?:the |my )?(?:trash|bin)$", re.I)),
    ]

    def _match(self, text: str) -> tuple[str, re.Match[str]] | None:
        t = text.strip().strip(".!?").strip()
        t = re.sub(r"^(?:can you|could you|would you|please)\s+", "", t, flags=re.I)
        for name, pat in self._PATTERNS:
            m = pat.match(t)
            if m:
                if name == "remind" and parse_reminder(t, self.clock()) is None:
                    return None
                if name in {"open", "quit"} and (len(m.group("app").split()) > 4
                                                 or re.search(r"\b(and|then)\b", m.group("app"), re.I)):
                    return None  # "open the email from Sam about..." is not an app
                return name, m
        return None

    def _one(self, text: str) -> InstantResult | None:
        hit = self._match(text)
        if hit is None:
            return None
        name, m = hit
        t = text.strip().strip(".!?")
        now = self.clock()
        mac = self.mac
        if name == "remind":
            parsed = parse_reminder(re.sub(r"^(?:can you|could you|please)\s+", "", t, flags=re.I), now)
            assert parsed is not None
            what, when = parsed
            self.reminders.add(what, when)
            spoken = re.sub(r"\bmy\b", "your", what, flags=re.I)
            return InstantResult(f"Done. I'll remind you to {spoken} {say_time(when, now)}.",
                                 [f"reminder:{when.isoformat(timespec='minutes')}"])
        if name == "open":
            spoken = m.group("app")
            key = spoken.strip().lower()
            if key in WEBSITES and key not in {"youtube"}:
                mac.open_url(WEBSITES[key])
                return InstantResult(f"Opening {spoken.strip()}.", [f"url:{WEBSITES[key]}"])
            app = app_name(spoken)
            if mac.open_app(app):
                return InstantResult(f"Opening {app}.", [f"open:{app}"])
            if key in WEBSITES:
                mac.open_url(WEBSITES[key])
                return InstantResult(f"Opening {spoken.strip()}.", [f"url:{WEBSITES[key]}"])
            return InstantResult(f"I can't find an app called {app} on this Mac.", [])
        if name == "quit":
            app = app_name(m.group("app"))
            try:
                mac.quit_app(app)
            except RuntimeError:
                return InstantResult(f"{app} isn't open.", [])
            return InstantResult(f"Closed {app}.", [f"quit:{app}"])
        if name in {"vol_down", "vol_up"}:
            cur = mac.get_volume()
            new = mac.set_volume(cur - STEP if name == "vol_down" else cur + STEP)
            return InstantResult(f"Volume {new}.", [f"volume:{new}"])
        if name == "vol_set":
            new = mac.set_volume(int(m.group("n")))
            return InstantResult(f"Volume {new}.", [f"volume:{new}"])
        if name in {"mute", "unmute"}:
            mac.set_muted(name == "mute")
            return InstantResult("Muted." if name == "mute" else "Sound's back.", [name])
        if name in {"pause", "play", "next", "prev"}:
            action = {"pause": "pause", "play": "play", "next": "next track",
                      "prev": "previous track"}[name]
            try:
                player = mac.media(action)
            except RuntimeError:
                return InstantResult("Nothing's playing.", [])
            return InstantResult({"pause": "Paused.", "play": "Playing.", "next": "Skipped.",
                                  "prev": "Going back."}[name], [f"media:{player}:{action}"])
        if name == "time":
            return InstantResult(f"It's {now.strftime('%-I:%M %p')}.", ["time"])
        if name == "date":
            return InstantResult(f"It's {now.strftime('%A, %B %-d')}.", ["date"])
        if name == "lock":
            mac.lock()
            return InstantResult("Locked.", ["lock"])
        if name == "shutdown":
            res = self.gate.request(Risk.SHUTDOWN, "shut down your computer",
                                    lambda: (mac.shutdown(), "Shutting down. Goodbye.")[1])
            return InstantResult(res.reply, ["gate:shutdown"], needs_approval=not res.ran,
                                 mood="angry")
        if name == "restart":
            res = self.gate.request(Risk.SHUTDOWN, "restart your computer",
                                    lambda: (mac.restart(), "Restarting.")[1])
            return InstantResult(res.reply, ["gate:restart"], needs_approval=not res.ran,
                                 mood="angry")
        if name == "trash":
            res = self.gate.request(Risk.DELETE, "empty your trash, which deletes those files for good",
                                    lambda: (mac.empty_trash(), "Trash emptied.")[1])
            return InstantResult(res.reply, ["gate:empty-trash"], needs_approval=not res.ran,
                                 mood="angry")
        return None  # pragma: no cover
