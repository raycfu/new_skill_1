"""Small macOS actions: open apps, volume, music, notifications, screenshots.

All of these use tools that ship with macOS (`open`, `osascript`,
`screencapture`, `sips`). Nothing needs admin rights. Every call goes
through one runner so tests can record commands instead of running them.
"""

from __future__ import annotations

import ctypes
import logging
import os
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Sequence

log = logging.getLogger(__name__)

Runner = Callable[[Sequence[str]], "subprocess.CompletedProcess[str]"]


_SECRET_ENV = ("NIM_API_KEY", "NVIDIA_API_KEY", "ELEVENLABS_API_KEY", "FISH_API_KEY", "GMAIL_APP_PASSWORD",
               "GOOGLE_CALENDAR_ICS")


def _real_runner(cmd: Sequence[str]) -> "subprocess.CompletedProcess[str]":
    # macOS tools never need Ultron's keys, so they don't get them.
    env = {k: v for k, v in os.environ.items() if k not in _SECRET_ENV}
    return subprocess.run(list(cmd), capture_output=True, text=True, timeout=20, env=env)


def _as(s: str) -> str:
    """Quote a string for AppleScript."""
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


@dataclass
class Mac:
    run: Runner = field(default=_real_runner)

    def osascript(self, script: str) -> str:
        res = self.run(["osascript", "-e", script])
        if res.returncode != 0:
            raise RuntimeError((res.stderr or "osascript failed").strip()[:200])
        return (res.stdout or "").strip()

    # apps ---------------------------------------------------------------
    def open_app(self, name: str) -> bool:
        res = self.run(["open", "-a", name])
        return res.returncode == 0

    def quit_app(self, name: str) -> None:
        self.osascript(f"tell application {_as(name)} to quit")

    def app_running(self, name: str) -> bool:
        try:
            out = self.osascript(
                f'tell application "System Events" to (name of processes) contains {_as(name)}'
            )
        except RuntimeError:
            return False
        return out.strip().lower() == "true"

    def open_url(self, url: str) -> None:
        self.run(["open", url])

    # volume -------------------------------------------------------------
    def get_volume(self) -> int:
        try:
            return int(self.osascript("output volume of (get volume settings)"))
        except (RuntimeError, ValueError):
            return 50

    def set_volume(self, level: int) -> int:
        level = max(0, min(100, int(level)))
        self.osascript(f"set volume output volume {level}")
        return level

    def set_muted(self, muted: bool) -> None:
        self.osascript(f"set volume output muted {'true' if muted else 'false'}")

    # music --------------------------------------------------------------
    def media(self, action: str) -> str:
        """action: playpause | play | pause | next track | previous track"""
        player = "Spotify" if self.app_running("Spotify") else "Music"
        self.osascript(f"tell application {_as(player)} to {action}")
        return player

    # notifications, screen, power -----------------------------------------
    def notify(self, title: str, message: str) -> None:
        try:
            self.osascript(f"display notification {_as(message)} with title {_as(title)}")
        except RuntimeError as exc:  # pragma: no cover
            log.info("Notification failed: %s", exc)

    def screen_permission(self) -> bool:
        """True if macOS lets us see other apps' windows (Screen Recording permission).

        Without it, macOS doesn't fail: it quietly hands back just the wallpaper, and the
        model would describe an empty desktop. So we check first.
        """
        if self.run is not _real_runner or sys.platform != "darwin":
            return True  # tests and other systems
        try:
            cg = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
            cg.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool
            if cg.CGPreflightScreenCaptureAccess():
                return True
            cg.CGRequestScreenCaptureAccess.restype = ctypes.c_bool
            cg.CGRequestScreenCaptureAccess()  # shows the macOS prompt / adds Ultron to the list
            return False
        except (OSError, AttributeError):
            return True  # can't tell, try anyway

    def screenshot(self, path: Path, max_px: int = 1280) -> Path:
        """Silent screenshot of the main screen, shrunk so the local model reads it fast."""
        if not self.screen_permission():
            raise RuntimeError(
                "I can't see your screen yet. Turn on Screen Recording for Ultron in "
                "System Settings > Privacy & Security, then restart Ultron."
            )
        res = self.run(["screencapture", "-x", "-m", "-t", "jpg", str(path)])
        if res.returncode != 0 or not path.exists():
            raise RuntimeError(
                "I couldn't take a screenshot. Give Ultron 'Screen Recording' permission in "
                "System Settings > Privacy & Security."
            )
        self.run(["sips", "-Z", str(max_px), str(path)])
        return path

    def shutdown(self) -> None:
        self.osascript('tell application "System Events" to shut down')

    def restart(self) -> None:
        self.osascript('tell application "System Events" to restart')

    def sleep(self) -> None:
        self.osascript('tell application "System Events" to sleep')

    def lock(self) -> None:
        self.run(["pmset", "displaysleepnow"])

    def empty_trash(self) -> None:
        self.osascript('tell application "Finder" to empty trash')

    def move_to_trash(self, path: Path) -> None:
        self.osascript(f"tell application \"Finder\" to delete (POSIX file {_as(str(path))} as alias)")
