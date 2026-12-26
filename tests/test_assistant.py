from datetime import datetime, timedelta
from email.message import EmailMessage

from ultron.calendar_ics import GoogleCalendar
from ultron.gmail import Gmail
from ultron.config import load_settings

from conftest import TZ, FakeEngine, FakeMac, make_ultron


def raw_mail(frm, subject, body, date):
    m = EmailMessage()
    m["From"], m["To"], m["Subject"], m["Date"] = frm, "ray@example.com", subject, date
    m["Message-ID"] = f"<{abs(hash(subject))}@example.com>"
    m.set_content(body)
    return m.as_bytes()


class FakeIMAP:
    def __init__(self, store, log):
        self.store, self.log = store, log

    def login(self, user, pw): self.log.append(("login", user))
    def select(self, box, readonly=False): self.log.append(("select", box, readonly)); return "OK", [b"1"]
    def uid(self, cmd, *args):
        self.log.append(("uid", cmd) + args)
        if cmd == "search":
            return "OK", [b" ".join(str(i).encode() for i in range(1, len(self.store) + 1))]
        return "OK", [(b"1 (BODY[] {10}", self.store[int(args[0]) - 1])]
    def append(self, box, flags, when, data): self.log.append(("append", box, flags))
    def logout(self): pass


class FakeSMTP:
    def __init__(self, sent): self.sent = sent
    def login(self, u, p): pass
    def send_message(self, msg): self.sent.append(msg)
    def quit(self): pass


ICS = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:1
DTSTART:20261221T150000Z
DTEND:20261221T153000Z
SUMMARY:Call with Sam
END:VEVENT
BEGIN:VEVENT
UID:2
DTSTART:20261214T190000Z
DTEND:20261214T200000Z
RRULE:FREQ=WEEKLY
SUMMARY:Team standup
END:VEVENT
END:VCALENDAR
"""


def gmail_with(log, sent, now):
    store = [
        raw_mail("Sam Lee <sam@acme.com>", "Invoice question", "Hey, can you resend the invoice?", (now - timedelta(days=4)).strftime("%a, %d %b %Y %H:%M:%S -0500")),
        raw_mail("Newsletter <news@x.com>", "Weekly digest", "Top stories", (now - timedelta(hours=2)).strftime("%a, %d %b %Y %H:%M:%S -0500")),
    ]
    return Gmail("ray@example.com", "app-pass", imap_factory=lambda: FakeIMAP(store, log), smtp_factory=lambda: FakeSMTP(sent))


def test_read_mail_does_not_mark_read(settings, now):
    log, sent = [], []
    u = make_ultron(settings, local=FakeEngine("[calm] Two new emails. Sam wants the invoice again."), gmail=gmail_with(log, sent, now), clock=lambda: now)
    r = u.handle("any new emails?")
    assert r.kind == "email" and "Sam" in r.text
    assert ("select", "INBOX", True) in log
    assert any(e[0] == "uid" and e[1] == "fetch" and e[3] == "(BODY.PEEK[])" for e in log)


def test_draft_then_send_needs_explicit_yes(settings, now):
    log, sent = [], []
    u = make_ultron(settings, local=FakeEngine("Hi Sam, resending it now. Ray"), gmail=gmail_with(log, sent, now), clock=lambda: now)
    u.handle("check my email")
    r = u.handle("reply to Sam saying I'll resend it today")
    assert "Drafted a reply to Sam Lee" in r.text
    assert any(e[0] == "append" and e[1] == '"[Gmail]/Drafts"' for e in log)
    assert sent == []
    r = u.handle("send it")
    assert r.approval and r.approval["risk"] == "send an email" and sent == []
    r = u.handle("hmm")
    assert sent == []  # not a yes
    r = u.handle("yes, send it")
    assert len(sent) == 1 and sent[0]["To"] == "sam@acme.com" and sent[0]["Subject"] == "Re: Invoice question"
    assert r.text.startswith("Sent to")


def test_calendar_whats_next(settings, now):
    cal = GoogleCalendar("https://calendar.google.com/secret.ics", fetch=lambda url: ICS)
    u = make_ultron(settings, calendar=cal, clock=lambda: now)  # 9:00 local = 14:00Z
    r = u.handle("what's next today?")
    assert "Call with Sam at 10 AM" in r.text and "Team standup at 2 PM" in r.text
    assert "secret" not in repr(cal)


def test_morning_brief_top3_and_nag(settings, now):
    log, sent = [], []
    cal = GoogleCalendar("x", fetch=lambda url: ICS)
    captured = {}

    def brain(messages):
        captured["system"] = messages[0].content
        return "[calm] First, call with Sam at 10. [disdainful] The thumbnail. Four days. Do it or drop it."

    u = make_ultron(settings, cloud=FakeEngine(brain), gmail=gmail_with(log, sent, now), calendar=cal, clock=lambda: now)
    u.brain.remember("Sam Lee at Acme is our biggest client", dept="clients")
    u.tasks.add("make the thumbnail for the next video", now.date() - timedelta(days=3))
    r = u.handle("Ultron, what should I worry about today?")
    assert r.kind == "brief" and r.mood == "angry"
    sysmsg = captured["system"]
    assert "TOP 3 FOR TODAY" in sysmsg and "Call with Sam" in sysmsg
    assert "1 client email you haven't answered since Thursday" in sysmsg
    assert "NAG LIST" in sysmsg and "ignored 4 days" in sysmsg
    assert sent == []


def test_brief_without_any_brain_uses_template(settings, now):
    from ultron.brains import BrainUnavailable
    import httpx
    u = make_ultron(settings, local=FakeEngine(fail=httpx.ConnectError("x")), clock=lambda: now)
    u.tasks.add("send the proposal to Acme", now.date() - timedelta(days=5))
    r = u.morning_brief()
    assert "send the proposal to Acme" in r.text and r.brain == "none"


def test_screen_is_local_and_deleted(settings, now):
    cloud, local, mac = FakeEngine("cloud"), FakeEngine("[calm] You're in VS Code, editing main.py."), FakeMac()
    u = make_ultron(settings, cloud=cloud, local=local, mac=mac, clock=lambda: now)
    r = u.handle("what's on my screen?")
    assert r.brain == "local" and "VS Code" in r.text and cloud.calls == []
    shot = [c for c in mac.cmds if c[0] == "screencapture"][0][-1]
    import os
    assert not os.path.exists(shot)


def test_chat_uses_profile_departments_lessons_and_adds_todos(settings, now):
    local = FakeEngine("[sarcastic] Make the tutorial. Today. <<todo: record the tutorial video>>")
    u = make_ultron(settings, local=local, clock=lambda: now)
    u.brain.remember("Tutorial videos get 3x the views of vlogs", dept="content")
    u.brain.remember("Stripe revenue was 12k in November", dept="money")
    r = u.handle("what should my next YouTube video be?")
    sysmsg = local.calls[-1]["messages"][0].content
    assert "VOICE PROFILE" in sysmsg and "Not a butler" in sysmsg
    assert "Tutorial videos" in sysmsg and "Stripe" not in sysmsg  # only the content department
    assert r.text == "Make the tutorial. Today." and r.speech.startswith("[sarcastic]")
    assert [t.text for t in u.tasks.open()] == ["record the tutorial video"]
    u.handle("that was wrong, I hate tutorials")
    u.handle("what video should I make next on YouTube?")
    assert "I hate tutorials" in local.calls[-1]["messages"][0].content


def test_profile_is_reread_every_turn_and_jarvis_is_one_line(settings, now):
    local = FakeEngine("Certainly.")
    u = make_ultron(settings, local=local, clock=lambda: now)
    u.handle("hello there")
    assert "You are Ultron" in local.calls[-1]["messages"][0].content
    jarvis = load_settings(root=settings.root, env={"ULTRON_VOICE_PROFILE": "ultron_jarvis_profile.md"})
    u.settings = jarvis
    u.handle("hello again")
    assert "You are Jarvis" in local.calls[-1]["messages"][0].content
    assert u.profile().face == "jarvis"


def test_buy_is_refused_and_done_ticks_off(settings, now):
    u = make_ultron(settings, clock=lambda: now)
    assert "don't buy" in u.handle("buy me the new MacBook").text
    u.tasks.add("answer Sam's invoice email", now.date())
    r = u.handle("I answered Sam's invoice email")
    assert r.kind == "task" and u.tasks.open() == []


def test_remember_command(settings, now):
    u = make_ultron(settings, clock=lambda: now)
    r = u.handle("remember that our editor Mia starts on Monday")
    assert r.kind == "memory" and "team" in r.text or "content" in r.text
