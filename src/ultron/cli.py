"""The `ultron` command.

    ultron serve                 start Ultron's server (the face starts this for you)
    ultron ask "open Spotify"    talk to Ultron by typing
    ultron brief                 the morning brief
    ultron doctor                check that everything is set up
    ultron brain import <folder> sort a folder of notes into departments
    ultron brain show            how much Ultron knows per department
    ultron tasks                 the nag list
    ultron say "text"            test the voice
"""

from __future__ import annotations

import argparse
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from .config import load_settings, redact, setup_logging


def _play(audio: bytes, mime: str) -> None:
    if not audio:
        return
    suffix = ".mp3" if "mpeg" in mime else ".wav"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as f:
        f.write(audio)
        path = f.name
    try:
        subprocess.run(["afplay", path], check=False)
    finally:
        os.unlink(path)


def _speak(settings, ultron, reply, quiet: bool) -> None:  # type: ignore[no-untyped-def]
    print(f"\nULTRON ({reply.brain}, {reply.seconds:.1f}s): {reply.text}")
    if reply.approval:
        print(f"  waiting for your yes: {reply.approval['summary']}")
    if quiet:
        return
    from .tts import voice_from_settings

    prof = ultron.profile()
    clip = voice_from_settings(settings).speak(
        reply.speech, voice_id=prof.fish_voice_id or settings.fish_voice_id,
        elevenlabs_voice_id=prof.elevenlabs_voice_id or settings.elevenlabs_voice_id,
        say_voice=prof.say_voice or settings.say_voice)
    _play(clip.audio, clip.mime)


def port_free(port: int, host: str = "127.0.0.1") -> bool:
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)  # same as the real server
        try:
            sock.bind((host, port))
        except OSError:
            return False
    return True


def _quit_cleanly_class():  # type: ignore[no-untyped-def]
    import uvicorn

    class QuitCleanly(uvicorn.Server):
        """uvicorn, plus a guarantee: after Quit (SIGTERM) or Ctrl+C the process is gone
        within a few seconds, even if a request is stuck waiting on a model."""

        grace = 6.0

        def handle_exit(self, sig, frame):  # type: ignore[no-untyped-def]
            if not getattr(self, "_watchdog", None):
                def force() -> None:
                    time.sleep(self.grace)
                    from .runtime import stop_started_ollama

                    stop_started_ollama(timeout=1)
                    os._exit(0)

                self._watchdog = threading.Thread(target=force, daemon=True)
                self._watchdog.start()
            super().handle_exit(sig, frame)

    return QuitCleanly


def cmd_serve(args) -> int:  # type: ignore[no-untyped-def]
    import secrets

    import uvicorn

    from .assistant import Ultron
    from .runtime import ensure_ollama, stop_started_ollama

    QuitCleanly = _quit_cleanly_class()
    from .server import create_app

    settings = load_settings()
    setup_logging(settings)
    if not port_free(settings.port):
        print(f"Port {settings.port} is already in use. Ultron may already be running "
              "(check the face, or quit it from its right-click menu).\n"
              f"If another app uses that port, put a different number in .env, e.g. ULTRON_PORT=8766")
        return 1
    state = ensure_ollama(settings.root, settings.ollama_host)
    print(f"Private brain runtime (Ollama): {state}")
    if state == "missing":
        print("The private brain isn't installed yet. Run: bash scripts/get_ollama.sh && bash scripts/get_model.sh")
    ultron = Ultron.from_settings(settings)
    token = secrets.token_urlsafe(24)
    tok = settings.data_dir / ".session-token"
    tok.parent.mkdir(parents=True, exist_ok=True)
    tok.write_text(token)
    os.chmod(tok, 0o600)
    if state != "missing":
        threading.Thread(target=ultron.brains.warm_up, daemon=True).start()
    app = create_app(settings, ultron, token=token)
    print(f"Ultron is listening on http://127.0.0.1:{settings.port}")
    server = QuitCleanly(uvicorn.Config(app, host="127.0.0.1", port=settings.port, log_level="warning",
                                        timeout_graceful_shutdown=3))
    # uvicorn hands SIGTERM back to the previous handler once it has stopped. Make that
    # handler a normal exit so the clean-up below always runs.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        server.run()
    finally:
        stop_started_ollama()
        tok.unlink(missing_ok=True)
    return 0


def cmd_ask(args) -> int:  # type: ignore[no-untyped-def]
    from .assistant import Ultron
    from .runtime import ensure_ollama

    settings = load_settings()
    setup_logging(settings)
    ensure_ollama(settings.root, settings.ollama_host)
    ultron = Ultron.from_settings(settings)
    text = " ".join(args.text)
    if text:
        _speak(settings, ultron, ultron.handle(text), args.quiet)
        return 0
    print("Type to talk to Ultron. Ctrl+C to quit.")
    try:
        while True:
            line = input("\nyou: ").strip()
            if line:
                _speak(settings, ultron, ultron.handle(line), args.quiet)
    except (KeyboardInterrupt, EOFError):
        print()
    return 0


def cmd_brief(args) -> int:  # type: ignore[no-untyped-def]
    from .assistant import Ultron
    from .runtime import ensure_ollama

    settings = load_settings()
    setup_logging(settings)
    ensure_ollama(settings.root, settings.ollama_host)
    ultron = Ultron.from_settings(settings)
    _speak(settings, ultron, ultron.morning_brief(), args.quiet)
    return 0


def cmd_say(args) -> int:  # type: ignore[no-untyped-def]
    from . import voice_tags
    from .profile import load_profile
    from .tts import voice_from_settings

    settings = load_settings()
    prof = load_profile(settings.voice_profile_path)
    t = voice_tags.parse_reply(" ".join(args.text) or "[calm] I am awake. [short pause] You may begin.")
    clip = voice_from_settings(settings).speak(
        t.speech, voice_id=prof.fish_voice_id or settings.fish_voice_id,
        elevenlabs_voice_id=prof.elevenlabs_voice_id or settings.elevenlabs_voice_id,
        say_voice=prof.say_voice or settings.say_voice)
    sent = voice_tags.for_engine(t.speech, clip.engine) if clip.engine in voice_tags.ENGINES else t.display
    print(f"voice: {clip.engine}  text sent: {sent}")
    _play(clip.audio, clip.mime)
    return 0


def cmd_doctor(args) -> int:  # type: ignore[no-untyped-def]
    from .brains import internet_check
    from .profile import load_profile
    from .runtime import bundled_ollama, model_installed, model_on_disk, ollama_up

    s = load_settings()
    ok = True

    def line(good: bool, label: str, fix: str = "") -> None:
        nonlocal ok
        mark = "OK  " if good else "FIX "
        print(f"[{mark}] {label}" + (f"\n        -> {fix}" if not good and fix else ""))

    def info(label: str) -> None:
        print(f"[ -- ] {label}")

    print("Ultron doctor\n")
    line(sys.platform == "darwin", "macOS", "Ultron's hands (apps, volume, screen) are written for macOS.")
    env = s.root / ".env"
    line(env.exists(), ".env file exists", "Copy .env.example to .env and fill in what you have.")
    up = ollama_up(s.ollama_host)
    line(up or bundled_ollama(s.root).exists(), "Private brain runtime (Ollama)",
         "Run: bash scripts/get_ollama.sh")
    if up:
        line(model_installed(s.ollama_host, s.local_model), f"Private brain model {s.local_model}",
             f"Run: bash scripts/get_model.sh   (downloads {s.local_model}, about 2 GB)")
    else:
        line(model_on_disk(s.root, s.local_model), f"Private brain model {s.local_model} (downloaded)",
             f"Run: bash scripts/get_model.sh   (downloads {s.local_model}, about 2 GB)")
        info("Ollama isn't running right now (that's fine, Ultron starts it for you)")
    if s.has_cloud_brain:
        info(f"Fast brain: NVIDIA {s.cloud_model} ({'internet OK' if internet_check(s.nvidia_host) else 'offline, will use the private brain'})")
    else:
        info("Fast brain: no NVIDIA key, so Ultron uses the private brain for everything (that's fine)")
    prof = load_profile(s.voice_profile_path)
    line(s.voice_profile_path.exists(), f"Voice profile: {s.voice_profile_path.name} ({prof.name})",
         "ULTRON_VOICE_PROFILE in .env points at a file that doesn't exist.")
    engine = s.voice_engine
    eleven_id = s.elevenlabs_voice_id or prof.elevenlabs_voice_id
    fish_id = s.fish_voice_id or prof.fish_voice_id
    if s.voice_engine_choice not in ("auto", engine):
        line(False, f"Voice engine '{s.voice_engine_choice}' (ULTRON_VOICE_ENGINE)",
             f"Its API key isn't in .env, so Ultron uses {engine} instead.")
    if engine == "elevenlabs":
        if eleven_id:
            info(f"Voice: ElevenLabs, model {s.elevenlabs_model}"
                 + (" (Fish Audio is the backup)" if s.fish_api_key else "")
                 + " (macOS 'say' when offline)")
        else:
            line(False, "ElevenLabs voice id", "Pick a voice in the ElevenLabs Voice Library and put its "
                 "voice ID in ELEVENLABS_VOICE_ID (or elevenlabs_voice_id: in the voice profile).")
    elif engine == "fish":
        if fish_id:
            info(f"Voice: Fish Audio, model {s.fish_model} (macOS 'say' when offline)")
        else:
            line(False, "Fish Audio voice id", "Pick a voice in the Fish Audio library and put its id in FISH_VOICE_ID.")
    else:
        info(f"Voice: macOS 'say' ({s.say_voice}). Add ELEVENLABS_API_KEY + ELEVENLABS_VOICE_ID for the "
             "real Ultron voice (or any voice AI tool, like Fish Audio: FISH_API_KEY + FISH_VOICE_ID).")
    whisper_dir = s.root / ".local" / "whisper"
    line(whisper_dir.exists() and any(whisper_dir.iterdir()), f"Local speech-to-text model ({s.whisper_model})",
         "Run: bash scripts/get_model.sh   (downloads it once, about 140 MB)")
    info("Gmail: connected (app password)" if s.has_gmail else "Gmail: not connected (optional)")
    info("Google Calendar: connected (secret iCal link)" if s.has_calendar else "Google Calendar: not connected (optional)")
    if s.ask_before_acting:
        print("[OK  ] Ask-before-acting is ON (sending email, deleting, buying, shutting down all wait for your yes)")
    else:
        print("[WARN] Ask-before-acting is OFF. Turn it back on: ULTRON_ASK_BEFORE_ACTING=true")
        ok = False
    node = (s.root / "face" / "node_modules" / "electron").exists()
    line(node, "Face app installed", "Run: cd face && npm install")
    # make sure no secret ever shows up in this output
    _ = redact("", s)
    return 0 if ok else 1


def cmd_brain(args) -> int:  # type: ignore[no-untyped-def]
    from .memory import Brain

    s = load_settings()
    brain = Brain(s.data_dir / "brain")
    brain.ensure()
    if args.action == "import":
        counts = brain.import_folder(Path(args.folder).expanduser())
        print("Sorted into departments:", counts)
    else:
        for dept, n in brain.stats().items():
            print(f"{dept:>9}: {n} notes  ({brain.path(dept)})")
    return 0


def cmd_tasks(args) -> int:  # type: ignore[no-untyped-def]
    from datetime import date

    from .nag import TaskBook

    s = load_settings()
    book = TaskBook(s.data_dir / "tasks.json")
    today = date.today()
    nag = {t.id for t in book.nag_list(today)}
    for t in book.open():
        flag = "  <- NAG" if t.id in nag else ""
        print(f"- {t.text} (open {t.days_open(today)} days){flag}")
    if not book.open():
        print("Nothing open.")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="ultron", description="Ray's Open Ultron")
    sub = p.add_subparsers(dest="cmd")
    sub.add_parser("serve").set_defaults(fn=cmd_serve)
    a = sub.add_parser("ask")
    a.add_argument("text", nargs="*")
    a.add_argument("--quiet", action="store_true", help="don't speak")
    a.set_defaults(fn=cmd_ask)
    b = sub.add_parser("brief")
    b.add_argument("--quiet", action="store_true")
    b.set_defaults(fn=cmd_brief)
    sy = sub.add_parser("say")
    sy.add_argument("text", nargs="*")
    sy.set_defaults(fn=cmd_say)
    sub.add_parser("doctor").set_defaults(fn=cmd_doctor)
    br = sub.add_parser("brain")
    br.add_argument("action", choices=["import", "show"])
    br.add_argument("folder", nargs="?", default=".")
    br.set_defaults(fn=cmd_brain)
    sub.add_parser("tasks").set_defaults(fn=cmd_tasks)
    args = p.parse_args(argv)
    if not getattr(args, "fn", None):
        p.print_help()
        return 0
    return int(args.fn(args) or 0)


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
