from datetime import datetime, timedelta

import pytest

from ultron.approval import ApprovalGate, Risk, is_explicit_yes
from ultron.commands import InstantCommands
from ultron.reminders import Reminders, parse_reminder, parse_when

from conftest import TZ, FakeMac


@pytest.fixture
def setup(tmp_path, now):
    mac = FakeMac(volume=50)
    gate = ApprovalGate()
    cmds = InstantCommands(mac, Reminders(tmp_path / "r.json"), gate, clock=lambda: now)
    return mac, gate, cmds


def test_open_spotify_and_volume_down(setup):
    mac, _, cmds = setup
    r = cmds.handle("open Spotify and turn the volume down")
    assert r.say == "Opening Spotify. Volume 35."
    assert ["open", "-a", "Spotify"] in mac.cmds and mac.volume == 35


def test_shared_verb_and_aliases(setup):
    mac, _, cmds = setup
    cmds.handle("open chrome and slack")
    assert ["open", "-a", "Google Chrome"] in mac.cmds and ["open", "-a", "Slack"] in mac.cmds


def test_volume_commands(setup):
    mac, _, cmds = setup
    cmds.handle("turn the volume up")
    assert mac.volume == 65
    cmds.handle("set the volume to 20")
    assert mac.volume == 20
    assert cmds.handle("mute").say == "Muted."


def test_unknown_app_and_non_commands(setup):
    _, _, cmds = setup
    assert "can't find" in cmds.handle("open Photoshopz").say
    assert cmds.handle("what should my next video be about") is None
    assert cmds.handle("open the email from Sam about the invoice") is None


def test_media_goes_to_spotify_when_running(setup):
    mac, _, cmds = setup
    assert cmds.handle("pause the music").say == "Paused."
    assert any('tell application "Spotify" to pause' in c for c in mac.joined())


def test_reminder(setup, now):
    _, _, cmds = setup
    r = cmds.handle("remind me to call Sam at five")
    assert r.say == "Done. I'll remind you to call Sam at 5 PM."
    item = cmds.reminders.upcoming()[0]
    assert item.text == "call Sam" and datetime.fromisoformat(item.due).hour == 17
    assert cmds.reminders.due(now) == []
    assert [x.text for x in cmds.reminders.due(now + timedelta(hours=9))] == ["call Sam"]


@pytest.mark.parametrize("phrase,hour,minute,days", [
    ("to stretch in 10 minutes", 9, 10, 0),
    ("at 7:30 pm to cook", 19, 30, 0),
    ("at 8 to check email", 20, 0, 0),
    ("tomorrow at 9am to run", 9, 0, 1),
    ("at noon to eat", 12, 0, 0),
])
def test_parse_when(now, phrase, hour, minute, days):
    t = parse_when(phrase, now)
    assert (t.hour, t.minute, (t.date() - now.date()).days) == (hour, minute, days)


def test_reminder_needs_a_time(now):
    assert parse_reminder("remind me to call Sam", now) is None


def test_shutdown_waits_for_yes(setup):
    mac, gate, cmds = setup
    r = cmds.handle("shut down my computer")
    assert r.needs_approval and "yes" in r.say.lower()
    assert not any("shut down" in c for c in mac.joined())
    assert gate.answer("maybe later").handled is False
    assert not any("shut down" in c for c in mac.joined())
    res = gate.answer("yes")
    assert res.ran and any('System Events" to shut down' in c for c in mac.joined())


def test_trash_cancelled_with_no(setup):
    mac, gate, cmds = setup
    cmds.handle("empty the trash")
    assert gate.answer("no").reply.startswith("Cancelled")
    assert not any("empty trash" in c for c in mac.joined())


def test_gate_rules():
    t = [0.0]
    gate = ApprovalGate(ttl=120, clock=lambda: t[0])
    ran = []
    gate.request(Risk.PURCHASE, "buy the course", lambda: ran.append(1) or "bought")
    assert not gate.answer("yes, open spotify").handled  # not an explicit yes to this
    t[0] = 121
    assert not gate.has_pending() and ran == []  # expired, never ran
    assert is_explicit_yes("Yes, send it.") and is_explicit_yes("do it") and not is_explicit_yes("yes but wait")


def test_gate_off_runs_immediately():
    gate = ApprovalGate(enabled=False)
    assert gate.request(Risk.DELETE, "delete x", lambda: "gone").ran
