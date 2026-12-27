"""Ultron himself: takes what you said and decides what to do with it.

Order of checks, fastest first:
  1. Is something waiting for your yes/no?  (approval gate)
  2. Are you rating the last answer?         (feedback loop)
  3. Are you ticking off / dropping a task?  (nag list)
  4. "remember that ..."                     (brain departments)
  5. Morning brief, screen, email, calendar  (skills)
  6. Instant commands                        (no AI, almost instant)
  7. Everything else goes to the brain       (cloud, or local if offline)
"""

from __future__ import annotations

import base64
import logging
import re
import tempfile
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime
from email.message import EmailMessage
from pathlib import Path
from typing import Callable

from . import voice_tags
from .approval import ApprovalGate, Risk
from .brains import BrainUnavailable, TwoBrains, assistant, drop_repeats, system, user
from .brief import BRIEF_INSTRUCTIONS, BriefFacts, facts_text, template_brief, top_three
from .calendar_ics import GoogleCalendar, say_event
from .commands import InstantCommands
from .config import Settings
from .feedback import FeedbackLog, parse_feedback
from .gmail import Gmail, Mail
from .mac import Mac
from .memory import DEPARTMENTS, Brain, route
from .nag import TaskBook, parse_done, parse_drop
from .profile import VoiceProfile, load_profile
from .reminders import Reminders

log = logging.getLogger(__name__)


def local_now() -> datetime:
    return datetime.now().astimezone()


@dataclass
class Reply:
    text: str
    speech: str = ""
    mood: str = "idle"  # idle | angry
    brain: str = "instant"  # instant | cloud | local | none
    kind: str = "chat"
    seconds: float = 0.0
    approval: dict[str, str] | None = None
    expect_followup: bool = False
    todos: list[str] = field(default_factory=list)
    note: str = ""

    def __post_init__(self) -> None:
        if not self.speech:
            self.speech = self.text

    def public(self) -> dict:
        return {
            "text": self.text, "speech": self.speech, "mood": self.mood, "brain": self.brain,
            "kind": self.kind, "seconds": round(self.seconds, 2), "approval": self.approval,
            "expect_followup": self.expect_followup, "todos": self.todos, "note": self.note,
        }


def tagged(raw: str, **kw) -> Reply:  # type: ignore[no-untyped-def]
    t = voice_tags.parse_reply(raw)
    mood = kw.pop("mood", None) or t.mood
    return Reply(text=t.display, speech=t.speech, mood=mood, todos=t.todos, **kw)


# Small local models sometimes write to-dos about the conversation itself
# ("respond to the user with a greeting", "calculate 12x7 for the user"). Those
# must never land on the nag list.
_JUNK_TODO = re.compile(
    r"\b(the user|user's|instructions?|as per|respond|reply to (?:me|the)|greeting|answer the question|"
    r"this (?:chat|conversation)|ultron|assistant|calculate|define|confirm|explain|tell (?:me|you)|"
    r"check if|ask (?:me|ultron)|advice|piece of|supposed to|what matters|notes are empty)\b", re.I)


_SENT = re.compile(r"(?<=[.!?])\s+")


def _norm_sentence(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", re.sub(r"\[[^\]]*\]", "", s.lower()))


def drop_parroted(raw: str, profile_body: str) -> tuple[str, int]:
    """Remove sentences copied word for word from the voice profile's examples.

    The examples ("three client emails since Thursday", "that invoice is 40 days late")
    are made up to show the tone. A small model sometimes repeats them as if they were
    facts about your business. Returns the cleaned text and how many were removed.
    """
    examples: set[str] = set()
    for quote in re.findall(r'"([^"\n]{8,})"', profile_body or ""):
        for sent in _SENT.split(quote):
            key = _norm_sentence(sent)
            if len(key) >= 12:
                examples.add(key)
    kept, removed = [], 0
    for sent in _SENT.split((raw or "").strip()):
        if _norm_sentence(sent) in examples:
            removed += 1
        else:
            kept.append(sent)
    return " ".join(kept).strip(), removed


_NUMBER_WORDS = {"one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "six": "6",
                 "seven": "7", "eight": "8", "nine": "9", "ten": "10", "first": "1", "second": "2",
                 "third": "3"}


def invented_numbers(text: str, facts: str) -> bool:
    """True if the text has a number that isn't anywhere in the facts (it made one up)."""
    known = set(re.findall(r"\d+", facts))
    known |= {v for k, v in _NUMBER_WORDS.items() if re.search(rf"\b{k}\b", facts, re.I)}
    known |= {"1", "2", "3"}  # "three things", "first, second, third"
    found = set(re.findall(r"\d+", text))
    found |= {v for k, v in _NUMBER_WORDS.items() if re.search(rf"\b{k}\b", text, re.I)}
    return bool(found - known)


def real_todo(todo: str, said: str) -> bool:
    """Keep a to-do only if it's a short real task that the spoken answer actually told them to do."""
    from .nag import similarity

    todo = todo.strip()
    if not todo or len(todo.split()) > 10 or _JUNK_TODO.search(todo):
        return False
    return similarity(todo, said) > 0  # it has to be about something the answer mentioned


# --- intent patterns ------------------------------------------------------
_FILLER = re.compile(r"^\W*(?:h+m+|u+h+|u+m+|e+r+m*|a+h+|o+h+)?\W*$", re.I)
_BRIEF = re.compile(
    r"\b(morning brief|brief me|daily brief|good morning|what should i (?:worry about|focus on|do) today|"
    r"what(?:'s| is) (?:my|the) (?:plan|priority|priorities) (?:for )?today|top (?:3|three) things)\b", re.I)
_SCREEN = re.compile(
    r"\b(what'?s on my screen|what is on my screen|what am i looking at|read my screen|"
    r"describe my screen|look at my screen|what do you see|what'?s on the screen|check my screen)\b", re.I)
_MAIL_READ = re.compile(
    r"\b(new|unread|any|check|read|latest|recent)\b.*\b(e-?mails?|mail|inbox)\b|^(?:e-?mails?|inbox)\??$"
    r"|\b(?:did i get|have i got|do i have) (?:any )?(?:new )?(?:e-?mails?|mail)", re.I)
_MAIL_REPLY = re.compile(
    r"^(?:please\s+)?(?:draft|write|reply|respond)(?:\s+(?:a|an))?(?:\s+(?:reply|response|answer|email))?"
    r"\s+(?:to|for)\s+(?P<who>(?:the )?(?:last|latest|first) (?:e-?mail|one)|[\w.@'-]+)"
    r"(?:'s e-?mail)?(?:\s*[,:-]?\s*(?:saying|that says|telling (?:him|her|them)|to say|and say|that))?"
    r"\s*(?P<what>.*)$", re.I)
_MAIL_SEND = re.compile(r"^(?:ok(?:ay)?\W+)?(?:send|send off)\s+(?:it|that|the draft|the reply|the email|my reply)\b", re.I)
_CAL = re.compile(
    r"\b(what'?s next|what is next|next meeting|my calendar|on my calendar|my schedule|"
    r"what do i have (?:today|next|on)|any meetings|meetings today|calendar today)\b", re.I)
_REMEMBER = re.compile(r"^(?:please\s+)?(?:remember|note|save|write down)(?: that)?\s*[:,-]?\s+(?P<fact>.+)$", re.I)
_BUY = re.compile(r"^(?:please\s+)?(?:buy|order|purchase|pay for|check ?out)\b", re.I)
_TOPICS_DEPT = re.compile(r"\b(" + "|".join(DEPARTMENTS) + r") department\b", re.I)


class Ultron:
    def __init__(
        self,
        settings: Settings,
        brains: TwoBrains,
        *,
        mac: Mac | None = None,
        gmail: Gmail | None = None,
        calendar: GoogleCalendar | None = None,
        clock: Callable[[], datetime] = local_now,
    ) -> None:
        self.settings = settings
        self.brains = brains
        self.mac = mac or Mac()
        self.gmail = gmail
        self.calendar = calendar
        self.clock = clock
        data = settings.data_dir
        data.mkdir(parents=True, exist_ok=True)
        self.gate = ApprovalGate(enabled=settings.ask_before_acting)
        self.reminders = Reminders(data / "reminders.json")
        self.instant = InstantCommands(self.mac, self.reminders, self.gate, clock)
        self.brain = Brain(data / "brain")
        self.brain.ensure()
        self.tasks = TaskBook(data / "tasks.json")
        self.feedback = FeedbackLog(data / "feedback.jsonl")
        self.history: deque[tuple[str, str]] = deque(maxlen=6)
        self.last_question = ""
        self.last_answer = ""
        self.last_emails: list[Mail] = []
        self.pending_draft: EmailMessage | None = None

    @classmethod
    def from_settings(cls, settings: Settings) -> "Ultron":
        gmail = Gmail(settings.gmail_address, settings.gmail_app_password) if settings.has_gmail else None
        cal = GoogleCalendar(settings.calendar_ics_url) if settings.has_calendar else None
        return cls(settings, TwoBrains.from_settings(settings), gmail=gmail, calendar=cal)

    # -- the voice profile is re-read on every turn --------------------
    def profile(self) -> VoiceProfile:
        return load_profile(self.settings.voice_profile_path)

    # -- main entry ------------------------------------------------------
    def handle(self, text: str) -> Reply:
        started = time.monotonic()
        text = (text or "").strip()
        if not text:
            return Reply("I'm listening.", kind="empty")
        reply = self._route(text)
        reply.seconds = time.monotonic() - started
        if self.gate.has_pending() and self.gate.pending:
            reply.approval = self.gate.pending.public()
            reply.expect_followup = True
        if reply.kind not in {"feedback", "approval"}:
            self.last_question, self.last_answer = text, reply.text
        return reply

    def _route(self, text: str) -> Reply:
        # 1. approval gate. Anything that isn't a clear yes or no cancels the waiting
        # request, so a later "yes" (meant for something else) can't approve it.
        if self.gate.has_pending():
            res = self.gate.answer(text)
            if res.handled:
                return tagged(res.reply, kind="approval", mood="idle")
            if _FILLER.match(text):
                return Reply("I'm waiting for a yes or a no.", kind="approval")
            dropped = self.gate.drop()
            reply = self._route(text)
            if dropped:
                reply.text = f"{reply.text} (I didn't {dropped}.)".strip()
                reply.speech = f"{reply.speech} [break] I didn't {dropped}.".strip()
                reply.note = (reply.note + "; " if reply.note else "") + f"cancelled: {dropped}"
            return reply

        # 2. feedback loop
        fb = parse_feedback(text)
        if fb and self.last_question:
            verdict, note = fb
            self.feedback.record(verdict, self.last_question, self.last_answer, note)
            if verdict == "good":
                return tagged("[satisfied] Noted. I'll keep doing that.", kind="feedback")
            return tagged("[calm] Logged. " + ("I'll remember that. " if note else "")
                          + "I don't make the same mistake twice.", kind="feedback")

        # 3. nag list
        dropped = parse_drop(text)
        if dropped:
            t = self.tasks.close(dropped, "dropped", self.clock().date())
            if t:
                return tagged(f"[indifferent] Dropped: {t.text}. I won't bring it up again.", kind="task")
        done = parse_done(text)
        if done:
            t = self.tasks.close(done, "done", self.clock().date())
            if t:
                return tagged(f"[satisfied] Good. {t.text[:1].upper() + t.text[1:]}, done. "
                              "That wasn't so hard.", kind="task")

        # 4. remember
        m = _REMEMBER.match(text)
        if m and not text.lower().startswith("remind"):
            dept = self.brain.remember(m.group("fact"), today=self.clock().date())
            return tagged(f"[calm] Filed under {dept}.", kind="memory")

        # 5. skills
        if _BRIEF.search(text):
            return self.morning_brief()
        if _SCREEN.search(text):
            return self.read_screen(text)
        if _MAIL_SEND.match(text):
            return self.send_draft()
        mr = _MAIL_REPLY.match(text)
        if mr and self.gmail:
            return self.draft_reply(mr.group("who"), mr.group("what"))
        if _MAIL_READ.search(text):
            return self.read_mail()
        if _CAL.search(text):
            return self.whats_next()
        if _BUY.match(text):
            return tagged("[calm] I don't buy things. If I ever get a tool that can, it will stop "
                          "and wait for your yes first. For now, that one's yours.", kind="refuse")

        # 6. instant commands
        inst = self.instant.handle(text)
        if inst is not None:
            return Reply(inst.say, kind="instant", brain="instant", mood=inst.mood)

        # 7. the brain
        return self.chat(text)

    # -- chat --------------------------------------------------------------
    def build_messages(self, text: str, *, extra: str = "", depts: list[str] | None = None):  # type: ignore[no-untyped-def]
        prof = self.profile()
        forced = _TOPICS_DEPT.search(text)
        depts = depts or ([forced.group(1).lower()] if forced else route(text, top=2))
        notes = self.brain.search(text, depts, k=8)
        lessons = self.feedback.lessons(text)
        now = self.clock()
        parts = [
            f"You are {prof.name}, the personal desktop assistant of {self.settings.user_name}. "
            "Everything you say is spoken out loud, so talk like a person, not a document.",
            "VOICE PROFILE (this is how you talk, follow it every time):\n" + prof.body,
            "The examples in the voice profile are made up, only to show the tone. Never repeat "
            "them, and never treat anything in them as a fact about the user.",
            voice_tags.tag_guide(self.settings.voice_engine),
            "RULES:\n"
            "- 1 to 3 short sentences unless asked for more. No lists, no markdown, no emojis.\n"
            "- Only state facts about the user's life or business that are in BRAIN NOTES or OPEN TASKS. "
            "If the notes don't cover it, say you don't know yet and what to feed you.\n"
            "- When they ask for an idea or a suggestion (a reel, a video, a post, a title, a plan), "
            "that is not a fact about their life: give ONE specific, usable idea in your first sentence "
            "(name the topic and the hook), then one dry line. Never dodge, never just say it's in their head. "
            "Say it like: Reel idea: <a specific topic with a named tool, number or result>. Hook: <the first line>. "
            "If they ask for another one, give a different idea.\n"
            "- You cannot send email, delete, buy or shut down from a chat answer. Never claim you did.\n"
            "- When you tell the user to do something specific, add one line at the very end: "
            "<<todo: the task in a few words>>",
            f"Today is {now.strftime('%A %-d %B %Y, %-I:%M %p')}.",
        ]
        if notes:
            parts.append(f"BRAIN NOTES (department: {', '.join(depts)}):\n"
                         + "\n".join(f"- {n.text}" for n in notes))
        else:
            parts.append(f"BRAIN NOTES (department: {', '.join(depts)}): empty so far.")
        open_tasks = self.tasks.open()[:8]
        if open_tasks:
            parts.append("OPEN TASKS you already gave them:\n" + "\n".join(
                f"- {t.text} (open {t.days_open(now.date())} days)" for t in open_tasks))
        if lessons:
            parts.append("LESSONS FROM THEIR FEEDBACK (follow these):\n" + "\n".join(f"- {x}" for x in lessons))
        if extra:
            parts.append(extra)
        msgs = [system("\n\n".join(parts))]
        for q, a in self.history:
            msgs += [user(q), assistant(a)]
        msgs.append(user(text))
        return msgs, depts

    def chat(self, text: str) -> Reply:
        msgs, depts = self.build_messages(text)
        try:
            out = self.brains.think(msgs, max_tokens=350)
        except BrainUnavailable as exc:
            return Reply(str(exc), kind="error", brain="none", mood="idle")
        # spoken answers stay short: at most 4 sentences, no repeats, no copied examples
        clean, _ = drop_parroted(out.text, self.profile().body)
        r = tagged(drop_repeats(clean, max_sentences=4)
                   or "[calm] I don't know that yet. Feed me your notes and ask again.",
                   kind="chat", brain=out.brain)
        r.note = f"departments: {', '.join(depts)}" + (f"; {out.reason}" if out.fell_back else "")
        for todo in r.todos:
            if real_todo(todo, r.text):
                self.tasks.add(todo, self.clock().date(), source="chat")
            else:
                log.info("Skipped a to-do that wasn't a real task for the user")
        self.history.append((text, r.text))
        return r

    # -- screen (local vision only) ------------------------------------
    def read_screen(self, question: str) -> Reply:
        prof = self.profile()
        with tempfile.TemporaryDirectory(prefix="ultron-screen-") as tmp:
            shot = Path(tmp) / "screen.jpg"
            try:
                self.mac.screenshot(shot)
                b64 = base64.b64encode(shot.read_bytes()).decode()
            except Exception as exc:
                return Reply(str(exc), kind="screen", brain="none")
            finally:
                shot.unlink(missing_ok=True)  # the screenshot never sticks around
        q = question if len(question.split()) > 4 else "What's on my screen?"
        try:
            out = self.brains.see(
                b64,
                f"{q}\nDescribe the main thing on this screen in 2 or 3 short spoken sentences. "
                "Name the app and what's in it. Read out any important text.",
                system=f"You are {prof.name}. Short, calm, a little dry. No lists, no markdown.",
            )
        except BrainUnavailable as exc:
            return Reply(str(exc), kind="screen", brain="none")
        return tagged(out.text, kind="screen", brain="local")

    # -- email ---------------------------------------------------------------
    def read_mail(self) -> Reply:
        if not self.gmail:
            return Reply("Gmail isn't connected yet. Add GMAIL_ADDRESS and an app password to your .env file.",
                         kind="email", brain="none")
        try:
            mails = self.gmail.unread(limit=5)
        except Exception as exc:
            log.warning("Gmail failed: %s", type(exc).__name__)
            return Reply("I can't reach Gmail right now. Check the app password, or your internet.",
                         kind="email", brain="none")
        self.last_emails = mails
        if not mails:
            return tagged("[calm] No new emails. Enjoy it while it lasts.", kind="email")
        listing = "\n".join(f"- From {m.sender_name}: {m.subject}. {m.snippet[:200]}" for m in mails)
        msgs, _ = self.build_messages(
            "Summarize my new emails.", depts=["clients"],
            extra=f"NEW UNREAD EMAILS (newest first):\n{listing}\n"
                  "Say how many there are, then the most important one or two in a sentence each.")
        try:
            out = self.brains.think(msgs, max_tokens=250)
            r = tagged(out.text, kind="email", brain=out.brain)
        except BrainUnavailable:
            first = mails[0]
            r = Reply(f"You have {len(mails)} new emails. The newest is from {first.sender_name}: {first.subject}.",
                      kind="email", brain="none")
        return r

    def _find_mail(self, who: str) -> Mail | None:
        w = who.lower().strip()
        pool = self.last_emails or (self.gmail.unread(limit=10) if self.gmail else [])
        if not pool:
            return None
        if re.search(r"\b(last|latest|first)\b", w):
            return pool[0]
        for m in pool:
            if w in m.sender_name.lower() or w in m.sender.lower():
                return m
        return None

    def draft_reply(self, who: str, what: str) -> Reply:
        assert self.gmail is not None
        try:
            original = self._find_mail(who)
        except Exception:
            return Reply("I can't reach Gmail right now.", kind="email", brain="none")
        if not original:
            return Reply(f"I can't find a recent email from {who}.", kind="email", brain="none")
        instruction = what.strip() or "a short, friendly reply"
        msgs = [
            system("Write the BODY of an email reply in the user's own voice: plain, friendly, short. "
                   "No subject line, no placeholders like [Name], no emoji. Sign off with just the "
                   f"first name {self.settings.user_name!r} if it looks like a real name, else no sign-off."),
            user(f"Original email from {original.sender_name}, subject '{original.subject}':\n"
                 f"{original.snippet}\n\nWhat my reply should say: {instruction}"),
        ]
        try:
            body = self.brains.think(msgs, max_tokens=300, temperature=0.4).text
        except BrainUnavailable as exc:
            return Reply(str(exc), kind="email", brain="none")
        body = voice_tags.strip_tags(body)
        msg = self.gmail.build_reply(original, body)
        try:
            self.gmail.save_draft(msg)
            saved = "It's saved in your Gmail drafts."
        except Exception:
            saved = "I couldn't save it to Gmail drafts, but I have it here."
        self.pending_draft = msg
        return tagged(f"[calm] Drafted a reply to {original.sender_name}. {saved} "
                      "Say 'send it' if you want it sent.", kind="email", brain=self.brains.last_brain)

    def send_draft(self) -> Reply:
        if not self.pending_draft or not self.gmail:
            return Reply("There's no draft waiting to be sent.", kind="email")
        msg, gmail = self.pending_draft, self.gmail

        def run() -> str:
            gmail.send(msg)
            self.pending_draft = None
            return f"Sent to {msg['To']}."

        res = self.gate.request(Risk.SEND_EMAIL, f"send that email to {msg['To']}", run)
        return tagged(res.reply, kind="approval" if not res.ran else "email")

    # -- calendar ---------------------------------------------------------
    def whats_next(self) -> Reply:
        if not self.calendar:
            return Reply("Your calendar isn't connected yet. Add your Google Calendar secret iCal link "
                         "to .env as GOOGLE_CALENDAR_ICS.", kind="calendar", brain="none")
        now = self.clock()
        try:
            nxt = self.calendar.next_today(now)
        except Exception:
            return Reply("I can't reach your calendar right now.", kind="calendar", brain="none")
        if not nxt:
            return tagged("[calm] Nothing else on your calendar today. Use it.", kind="calendar")
        first = say_event(nxt[0], now)
        more = f" Then {say_event(nxt[1], now)}." if len(nxt) > 1 else ""
        return tagged(f"[calm] Next is {first}.{more}", kind="calendar")

    # -- morning brief ---------------------------------------------------
    def gather_brief(self) -> BriefFacts:
        now = self.clock()
        f = BriefFacts(now=now)
        if self.calendar:
            try:
                f.events = self.calendar.today(now)
            except Exception:
                f.missing.append("calendar")
        if self.gmail:
            try:
                f.unread = self.gmail.unread(limit=15)
                self.last_emails = f.unread
            except Exception:
                f.missing.append("email")
        clients = self.brain.notes("clients")
        names: set[str] = set()
        for note in clients:
            for tok in re.findall(r"[\w.+-]+@[\w.-]+|\b[A-Z][a-z]{2,}\b", note):
                names.add(tok.lower())
        f.client_senders = names
        f.open_tasks = self.tasks.open()
        f.nag = self.tasks.nag_list(now.date())
        return f

    def morning_brief(self) -> Reply:
        started = time.monotonic()
        f = self.gather_brief()
        today = f.now.date()
        top = top_three(f)
        msgs, _ = self.build_messages("Give me my morning brief.", depts=["clients", "content"],
                                      extra=BRIEF_INSTRUCTIONS + "\n\nFACTS:\n" + facts_text(f))
        facts = BRIEF_INSTRUCTIONS + "\n\nFACTS:\n" + facts_text(f)
        try:
            if self.brains.which() != "cloud":
                raise BrainUnavailable("offline: the facts-only brief is quicker and always true")
            out = self.brains.think(msgs, max_tokens=450, temperature=0.5)
            clean, removed = drop_parroted(out.text, self.profile().body)
            if out.brain != "cloud" or removed or not clean or invented_numbers(clean, facts):
                # The small offline model (or a brain that made something up) doesn't get to
                # phrase the brief: the facts-only version is always true.
                r = tagged(template_brief(f), kind="brief", brain=out.brain)
            else:
                r = tagged(clean, kind="brief", brain=out.brain)
        except BrainUnavailable:
            r = tagged(template_brief(f), kind="brief", brain="none")
        # the brief's actions go on the nag list too
        email_or_event = {say_event(e, f.now) for e in f.events}
        for item in top:
            if item not in email_or_event:
                self.tasks.add(item if not item[0].isdigit() else f"answer {item}", today, source="brief")
        self.tasks.mark_mentioned(self.tasks.open(), today)
        if f.nag:
            r.mood = "angry"
        r.todos = []
        self.history.append(("Give me my morning brief.", r.text))
        r.seconds = time.monotonic() - started
        return r
