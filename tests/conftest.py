"""Shared test helpers. No test touches the network, a real API, Gmail, or your Mac."""

from __future__ import annotations

import socket
import subprocess
from datetime import datetime, timezone, timedelta
from pathlib import Path

import pytest

from ultron.assistant import Ultron
from ultron.brains import TwoBrains
from ultron.config import load_settings
from ultron.mac import Mac

TZ = timezone(timedelta(hours=-5))


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    """Any attempt to open a real network connection fails the test."""
    def guard(*a, **k):
        raise AssertionError("tests must not use the network")
    monkeypatch.setattr(socket, "create_connection", guard)
    monkeypatch.setattr(socket.socket, "connect", guard)


class FakeEngine:
    """Stands in for an OpenJarvis engine (NIMEngine / OllamaEngine)."""

    def __init__(self, reply="[calm] Fine.", fail: Exception | None = None):
        self.reply, self.fail, self.calls = reply, fail, []

    def generate(self, messages, *, model, temperature=0.7, max_tokens=1024, **kw):
        self.calls.append({"messages": messages, "model": model, "kw": kw})
        if self.fail:
            raise self.fail
        reply = self.reply(messages) if callable(self.reply) else self.reply
        return {"content": reply}


class FakeMac(Mac):
    """Records the macOS commands instead of running them."""

    def __init__(self, volume=50, apps=("Spotify", "Notes", "Slack", "Google Chrome")):
        self.cmds: list[list[str]] = []
        self.volume = volume
        self.apps = set(apps)
        super().__init__(run=self._run)

    def _run(self, cmd):
        cmd = list(cmd)
        self.cmds.append(cmd)
        out, code = "", 0
        if cmd[:2] == ["open", "-a"]:
            code = 0 if cmd[2] in self.apps else 1
        elif cmd[0] == "osascript":
            script = cmd[2]
            if script.startswith("output volume"):
                out = str(self.volume)
            elif script.startswith("set volume output volume"):
                self.volume = int(script.split()[-1])
            elif "(name of processes) contains" in script:
                out = "true" if '"Spotify"' in script else "false"
        elif cmd[0] == "screencapture":
            Path(cmd[-1]).write_bytes(b"\xff\xd8\xff fake jpeg")
        return subprocess.CompletedProcess(cmd, code, out, "")

    def joined(self):
        return [" ".join(c) for c in self.cmds]


@pytest.fixture
def now():
    return datetime(2026, 12, 21, 9, 0, tzinfo=TZ)  # a Monday morning


@pytest.fixture
def settings(tmp_path):
    root = tmp_path / "ultron"
    root.mkdir()
    repo = Path(__file__).resolve().parents[1]
    (root / "voice_profile.md").write_text((repo / "voice_profile.md").read_text())
    (root / "ultron_jarvis_profile.md").write_text((repo / "ultron_jarvis_profile.md").read_text())
    return load_settings(root=root, env={})


def make_ultron(settings, *, cloud=None, local=None, mac=None, clock=None, online=True, **kw):
    brains = TwoBrains(cloud=cloud, local=local or FakeEngine(), cloud_model="nvidia/test",
                       local_model="local-test", online=lambda: online)
    return Ultron(settings, brains, mac=mac or FakeMac(), clock=clock or (lambda: datetime.now(TZ)), **kw)


@pytest.fixture
def ultron_factory(settings):
    return lambda **kw: make_ultron(settings, **kw)
