"""Ultron's local server. The floating face talks to it.

It only listens on 127.0.0.1 (this computer). Every request needs the
session token that the server writes to data/.session-token when it starts,
so a random website in your browser can't talk to Ultron.
"""

from __future__ import annotations

import asyncio
import logging
import secrets
import threading
import time
import uuid
from collections import OrderedDict
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import Response

from .assistant import Reply, Ultron
from .config import Settings
from .ears import LocalEars
from .tts import Voice, voice_from_settings

log = logging.getLogger(__name__)


@dataclass
class Clip:
    audio: bytes
    mime: str


class AudioCache:
    def __init__(self, size: int = 20) -> None:
        self._items: OrderedDict[str, Clip] = OrderedDict()
        self._size = size
        self._lock = threading.Lock()

    def put(self, clip: Clip) -> str:
        key = uuid.uuid4().hex
        with self._lock:
            self._items[key] = clip
            while len(self._items) > self._size:
                self._items.popitem(last=False)
        return key

    def get(self, key: str) -> Clip | None:
        with self._lock:
            return self._items.get(key)


class EventHub:
    """Push events (state changes, reminders) to every open face window."""

    def __init__(self) -> None:
        self.loop: asyncio.AbstractEventLoop | None = None
        self.queues: set[asyncio.Queue[dict]] = set()

    def publish(self, event: dict) -> None:
        if not self.loop:
            return
        for q in list(self.queues):
            self.loop.call_soon_threadsafe(q.put_nowait, event)


def create_app(settings: Settings, ultron: Ultron, *, voice: Voice | None = None,
               ears: LocalEars | None = None, token: str | None = None,
               background: bool = True) -> FastAPI:
    voice = voice or voice_from_settings(settings)
    ears = ears or LocalEars(settings.whisper_model, settings.root / ".local" / "whisper",
                             settings.wake_word)
    if hasattr(ears, "log_heard"):
        ears.log_heard = settings.log_heard
    token = token or secrets.token_urlsafe(24)
    audio = AudioCache()
    hub = EventHub()
    lock = threading.Lock()  # one conversation turn at a time
    stop = threading.Event()

    def reminder_loop() -> None:
        while not stop.wait(5):
            try:
                for r in ultron.reminders.due(ultron.clock()):
                    say = f"Reminder. {r.text}."
                    ultron.mac.notify("Ultron", f"Reminder: {r.text}")
                    hub.publish({"type": "reply", **_speak(Reply(say, kind="reminder"))})
            except Exception:  # pragma: no cover
                log.exception("reminder loop")

    @asynccontextmanager
    async def lifespan(app: FastAPI):  # type: ignore[no-untyped-def]
        hub.loop = asyncio.get_running_loop()
        if background:
            threading.Thread(target=reminder_loop, daemon=True).start()
            threading.Thread(target=ears.warm_up, daemon=True).start()
        yield
        stop.set()
        hub.publish({"type": "bye"})  # let open face connections end so shutdown is quick

    app = FastAPI(title="Ultron", lifespan=lifespan, docs_url=None, redoc_url=None)
    app.state.token = token
    allowed_hosts = {f"127.0.0.1:{settings.port}", f"localhost:{settings.port}", "testserver"}

    def guard(request: Request, x_ultron_token: str = Header(default="")) -> None:
        if request.headers.get("host", "") not in allowed_hosts:
            raise HTTPException(403, "wrong host")
        if not secrets.compare_digest(x_ultron_token, token):
            raise HTTPException(401, "missing or wrong session token")

    def _speak(reply: Reply) -> dict[str, Any]:
        prof = ultron.profile()
        clip = voice.speak(reply.speech,
                           voice_id=prof.fish_voice_id or settings.fish_voice_id,
                           elevenlabs_voice_id=prof.elevenlabs_voice_id or settings.elevenlabs_voice_id,
                           say_voice=prof.say_voice or settings.say_voice)
        data = reply.public()
        data["voice"] = clip.engine
        data["face"] = prof.face
        data["audio_url"] = f"/api/audio/{audio.put(Clip(clip.audio, clip.mime))}" if clip.audio else None
        return data

    def _turn(text: str, speak: bool = True) -> dict[str, Any]:
        hub.publish({"type": "state", "state": "thinking"})
        with lock:
            reply = ultron.handle(text)
        data = _speak(reply) if speak else reply.public()
        log.info("turn kind=%s brain=%s %.2fs", reply.kind, reply.brain, reply.seconds)
        return data

    def host_only(request: Request) -> None:
        if request.headers.get("host", "") not in allowed_hosts:
            raise HTTPException(403, "wrong host")

    @app.get("/api/health", dependencies=[Depends(host_only)])
    def health() -> dict[str, Any]:  # no token needed: says nothing private
        prof = ultron.profile()
        return {
            "ok": True,
            "name": prof.name,
            "face": prof.face,
            "brain": {"cloud_configured": settings.has_cloud_brain, "now": ultron.brains.which()},
            "voice": voice.primary,
            "ears": "ready" if ears.ready() else "loading",
            "ask_before_acting": ultron.gate.enabled,
        }

    @app.post("/api/ask", dependencies=[Depends(guard)])
    def ask(body: dict[str, Any]) -> dict[str, Any]:
        return _turn(str(body.get("text", "")), speak=bool(body.get("speak", True)))

    @app.post("/api/hear", dependencies=[Depends(guard)])
    async def hear(request: Request, followup: bool = False) -> dict[str, Any]:
        wav = await request.body()
        if len(wav) > 5_000_000:
            raise HTTPException(413, "too long")
        started = time.monotonic()
        heard = await asyncio.to_thread(ears.hear, wav)
        stt_s = time.monotonic() - started
        if not heard.transcript:
            return {"ignored": True, "transcript": ""}
        if not heard.woke and not followup:
            return {"ignored": True, "transcript": heard.transcript}
        command = heard.command if heard.woke else heard.transcript
        if heard.woke and not command:
            return {"ignored": False, "wake_only": True, "transcript": heard.transcript}
        data = await asyncio.to_thread(_turn, command)
        data["transcript"] = heard.transcript
        data["stt_seconds"] = round(stt_s, 2)
        return data

    @app.post("/api/brief", dependencies=[Depends(guard)])
    def brief() -> dict[str, Any]:
        hub.publish({"type": "state", "state": "thinking"})
        started = time.monotonic()
        with lock:
            reply = ultron.morning_brief()
        reply.seconds = time.monotonic() - started
        return _speak(reply)

    @app.post("/api/approval/{action_id}", dependencies=[Depends(guard)])
    def approval(action_id: str, body: dict[str, Any]) -> dict[str, Any]:
        with lock:
            if body.get("decision") == "yes":
                res = ultron.gate.approve(action_id)
                text = res.reply
            else:
                text = ultron.gate.deny(action_id)
        return _speak(Reply(text, kind="approval"))

    @app.post("/api/feedback", dependencies=[Depends(guard)])
    def feedback(body: dict[str, Any]) -> dict[str, Any]:
        verdict = "good" if body.get("verdict") == "good" else "wrong"
        if not ultron.last_question:
            return {"ok": False}
        ultron.feedback.record(verdict, ultron.last_question, ultron.last_answer, str(body.get("note", "")))
        return {"ok": True, "counts": ultron.feedback.counts()}

    @app.get("/api/audio/{key}", dependencies=[Depends(guard)])
    def get_audio(key: str) -> Response:
        clip = audio.get(key)
        if not clip:
            raise HTTPException(404)
        return Response(clip.audio, media_type=clip.mime)

    @app.get("/api/status", dependencies=[Depends(guard)])
    def status() -> dict[str, Any]:
        today = ultron.clock().date()
        return {
            "brain_departments": ultron.brain.stats(),
            "open_tasks": [t.text for t in ultron.tasks.open()],
            "nag_list": [{"task": t.text, "days": t.days_open(today)} for t in ultron.tasks.nag_list(today)],
            "feedback": ultron.feedback.counts(),
            "reminders": [{"text": r.text, "due": r.due} for r in ultron.reminders.upcoming()],
        }

    @app.websocket("/ws")
    async def ws(socket: WebSocket) -> None:
        if socket.query_params.get("token", "") != token:
            await socket.close(code=4401)
            return
        await socket.accept()
        q: asyncio.Queue[dict] = asyncio.Queue()
        hub.queues.add(q)

        async def until_closed() -> None:
            # the face never sends anything; this returns when it disconnects
            while (await socket.receive()).get("type") != "websocket.disconnect":
                pass

        closed = asyncio.ensure_future(until_closed())
        try:
            while not closed.done():
                getter = asyncio.ensure_future(q.get())
                done, _ = await asyncio.wait({getter, closed}, return_when=asyncio.FIRST_COMPLETED)
                if getter not in done:
                    getter.cancel()
                    break
                event = getter.result()
                if event.get("type") == "bye":
                    break
                await socket.send_json(event)
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            closed.cancel()
            hub.queues.discard(q)

    return app
