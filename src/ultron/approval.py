"""The approval gate: Ultron always asks first.

Before Ultron SENDS an email, DELETES anything, BUYS anything, or SHUTS DOWN
(or restarts) your computer, it stops and waits for an explicit "yes".

* Only a clear yes runs it ("yes", "yes send it", "do it", "confirm", "go ahead").
  A yes that names a different action doesn't count ("send it" can't approve a shutdown).
* "no", "cancel", "stop" cancels it.
* Saying anything else cancels it too, so a "yes" meant for something later can never
  approve an old request. It also expires after 2 minutes.
* It is ON by default (ULTRON_ASK_BEFORE_ACTING=true). Keep it on.
"""

from __future__ import annotations

import logging
import re
import time
import uuid
from dataclasses import dataclass, field
from enum import Enum
from typing import Callable

log = logging.getLogger(__name__)


class Risk(str, Enum):
    SEND_EMAIL = "send an email"
    DELETE = "delete something"
    PURCHASE = "buy something"
    SHUTDOWN = "shut down or restart the computer"


_YES = re.compile(
    r"^\W*(yes|yeah|yep|yup|confirm(ed)?|approve(d)?|do it|go ahead|send it|yes please|affirmative)"
    r"(\W+(do it|send it|go ahead|please|confirm(ed)?|shut it down|delete it|i'?m sure))*\W*$",
    re.IGNORECASE,
)
_NO = re.compile(
    r"^\W*(no|nope|nah|cancel|stop|don'?t|do not|wait|never ?mind|abort|hold on)\b",
    re.IGNORECASE,
)


# A yes that names an action only approves that kind of action.
_YES_FOR = {
    "send": {Risk.SEND_EMAIL},
    "delete": {Risk.DELETE},
    "shut": {Risk.SHUTDOWN},
}


def is_explicit_yes(text: str, risk: "Risk | None" = None) -> bool:
    t = (text or "").strip()
    if not _YES.match(t):
        return False
    if risk is not None:
        low = t.lower()
        for verb, risks in _YES_FOR.items():
            if verb in low and risk not in risks:
                return False
    return True


def is_no(text: str) -> bool:
    return bool(_NO.match((text or "").strip()))


@dataclass
class PendingAction:
    risk: Risk
    summary: str
    run: Callable[[], str] = field(repr=False)
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:8])
    created: float = field(default_factory=time.time)

    def public(self) -> dict[str, str]:
        return {"id": self.id, "risk": self.risk.value, "summary": self.summary}


@dataclass
class GateResult:
    handled: bool
    reply: str = ""
    ran: bool = False


class ApprovalGate:
    def __init__(self, enabled: bool = True, ttl: float = 120.0,
                 clock: Callable[[], float] = time.time) -> None:
        self.enabled = enabled
        self.ttl = ttl
        self._clock = clock
        self.pending: PendingAction | None = None
        self.history: list[dict[str, str]] = []

    def request(self, risk: Risk, summary: str, run: Callable[[], str]) -> GateResult:
        """Ask before doing something risky. Returns what Ultron should say."""
        if not self.enabled:
            log.warning("Approval gate is OFF: running '%s' without asking", summary)
            return GateResult(True, self._run(PendingAction(risk, summary, run)), ran=True)
        self.pending = PendingAction(risk, summary, run, created=self._clock())
        return GateResult(True, f"Before I {summary}, I need a yes from you. Say yes, or say no.")

    def has_pending(self) -> bool:
        if self.pending and self._clock() - self.pending.created > self.ttl:
            self.history.append({"summary": self.pending.summary, "result": "expired"})
            self.pending = None
        return self.pending is not None

    def answer(self, text: str) -> GateResult:
        """Handle the user's reply while something is waiting for approval."""
        if not self.has_pending():
            return GateResult(False)
        assert self.pending is not None
        if is_explicit_yes(text, self.pending.risk):
            return GateResult(True, self._run(self.pending), ran=True)
        if is_no(text):
            return GateResult(True, self.deny())
        return GateResult(False)

    def approve(self, action_id: str) -> GateResult:
        if self.has_pending() and self.pending and self.pending.id == action_id:
            return GateResult(True, self._run(self.pending), ran=True)
        return GateResult(True, "That request already expired. Ask me again.")

    def drop(self) -> str:
        """The user moved on to something else: forget the waiting request."""
        if not self.pending:
            return ""
        summary = self.pending.summary
        self.history.append({"summary": summary, "result": "dropped (you moved on)"})
        self.pending = None
        return summary

    def deny(self, action_id: str | None = None) -> str:
        if self.pending and (action_id is None or self.pending.id == action_id):
            self.history.append({"summary": self.pending.summary, "result": "cancelled"})
            self.pending = None
            return "Cancelled. Nothing happened."
        return "Nothing was waiting."

    def _run(self, action: PendingAction) -> str:
        self.pending = None
        try:
            out = action.run()
            self.history.append({"summary": action.summary, "result": "done"})
            return out
        except Exception as exc:
            self.history.append({"summary": action.summary, "result": f"failed: {type(exc).__name__}"})
            log.warning("Approved action failed: %s", type(exc).__name__)
            return f"I tried, and it failed: {str(exc)[:120]}"
