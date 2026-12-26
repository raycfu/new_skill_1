from fastapi.testclient import TestClient

from ultron.ears import Heard
from ultron.server import create_app
from ultron.tts import Speech

from conftest import make_ultron


class FakeVoice:
    primary = "say"
    def speak(self, text, **kw): return Speech(b"RIFFaudio", "audio/wav", "say")


class FakeEars:
    def __init__(self, heard): self.heard = heard
    def hear(self, wav): return self.heard
    def ready(self): return True
    def warm_up(self): pass


def client(settings, heard=None, **kw):
    u = make_ultron(settings, **kw)
    app = create_app(settings, u, voice=FakeVoice(), ears=FakeEars(heard or Heard("", False, "")), token="t0k", background=False)
    return TestClient(app), u


def test_health_is_open_but_everything_else_needs_the_token(settings):
    c, _ = client(settings)
    h = c.get("/api/health").json()
    assert h["ok"] and h["ask_before_acting"] is True and h["brain"]["now"] == "local"
    assert c.post("/api/ask", json={"text": "hi"}).status_code == 401
    assert c.post("/api/ask", json={"text": "hi"}, headers={"X-Ultron-Token": "t0k", "host": "evil.com"}).status_code == 403


def test_ask_returns_text_and_audio(settings):
    c, _ = client(settings)
    r = c.post("/api/ask", json={"text": "what time is it"}, headers={"X-Ultron-Token": "t0k"}).json()
    assert r["brain"] == "instant" and r["text"].startswith("It's") and r["audio_url"]
    audio = c.get(r["audio_url"], headers={"X-Ultron-Token": "t0k"})
    assert audio.content == b"RIFFaudio"


def test_hear_ignores_speech_without_wake_word(settings):
    c, _ = client(settings, heard=Heard("nice weather", False, ""))
    assert c.post("/api/hear", content=b"x", headers={"X-Ultron-Token": "t0k"}).json()["ignored"]
    # ...unless it's a follow-up (after "Ultron" or a question that needs a yes)
    r = c.post("/api/hear?followup=true", content=b"x", headers={"X-Ultron-Token": "t0k"}).json()
    assert r.get("ignored") is not True


def test_hear_with_wake_word_runs_the_command(settings):
    c, _ = client(settings, heard=Heard("Ultron, what time is it", True, "what time is it"))
    r = c.post("/api/hear", content=b"x", headers={"X-Ultron-Token": "t0k"}).json()
    assert r["kind"] == "instant" and r["transcript"] == "Ultron, what time is it"


def test_approval_button(settings):
    c, u = client(settings)
    r = c.post("/api/ask", json={"text": "restart my computer"}, headers={"X-Ultron-Token": "t0k"}).json()
    aid = r["approval"]["id"]
    r = c.post(f"/api/approval/{aid}", json={"decision": "no"}, headers={"X-Ultron-Token": "t0k"}).json()
    assert r["text"].startswith("Cancelled")
    assert not any("restart" in x for x in u.mac.joined())


def test_brief_and_feedback_endpoints(settings):
    c, u = client(settings)
    assert c.post("/api/brief", headers={"X-Ultron-Token": "t0k"}).json()["kind"] == "brief"
    assert c.post("/api/feedback", json={"verdict": "good"}, headers={"X-Ultron-Token": "t0k"}).json()["ok"] is False  # nothing asked yet
    c.post("/api/ask", json={"text": "what time is it"}, headers={"X-Ultron-Token": "t0k"})
    assert c.post("/api/feedback", json={"verdict": "good"}, headers={"X-Ultron-Token": "t0k"}).json()["counts"]["good"] == 1
