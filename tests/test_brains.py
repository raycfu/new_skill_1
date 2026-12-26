import json

import httpx
import pytest

from openjarvis.engine.nim import NIMEngine
from openjarvis.engine.ollama import OllamaEngine
from ultron.brains import BrainUnavailable, TwoBrains, drop_repeats, make_cloud_engine, make_local_engine, strip_reasoning, user
from ultron.config import load_settings

from conftest import FakeEngine


def brains(cloud, local, online=True):
    return TwoBrains(cloud=cloud, local=local, cloud_model="nvidia/x", local_model="loc", online=lambda: online)


def test_uses_cloud_when_online():
    cloud, local = FakeEngine("cloud says hi"), FakeEngine("local says hi")
    r = brains(cloud, local).think([user("hi")])
    assert (r.brain, r.text) == ("cloud", "cloud says hi")
    assert cloud.calls[0]["model"] == "nvidia/x"
    assert cloud.calls[0]["kw"]["chat_template_kwargs"] == {"enable_thinking": False}
    assert local.calls == []


def test_falls_back_when_cloud_fails_and_cools_down():
    cloud, local = FakeEngine(fail=httpx.ConnectError("down")), FakeEngine("local")
    b = brains(cloud, local)
    r = b.think([user("hi")])
    assert r.brain == "local" and r.fell_back
    b.think([user("again")])
    assert len(cloud.calls) == 1  # cloud is skipped during the cool-down


def test_offline_goes_straight_to_local():
    cloud, local = FakeEngine("cloud"), FakeEngine("local")
    r = brains(cloud, local, online=False).think([user("hi")])
    assert r.brain == "local" and cloud.calls == []


def test_no_key_means_local_only():
    r = brains(None, FakeEngine("local")).think([user("hi")])
    assert r.brain == "local" and not r.fell_back


def test_images_never_go_to_the_cloud():
    cloud, local = FakeEngine("cloud"), FakeEngine("a code editor")
    r = brains(cloud, local).see("aGVsbG8=", "what's on my screen?")
    assert r.brain == "local" and cloud.calls == []
    assert local.calls[0]["messages"][-1].images == ["aGVsbG8="]


def test_local_down_raises_clear_error():
    with pytest.raises(BrainUnavailable):
        brains(None, FakeEngine(fail=httpx.ConnectError("no ollama"))).think([user("hi")])


def test_cleanup_helpers():
    assert strip_reasoning("<think>hmm</think> Answer.") == "Answer."
    assert drop_repeats("Go now. Go now. Then rest.") == "Go now. Then rest."


def test_real_openjarvis_engines_are_used(tmp_path, monkeypatch):
    s = load_settings(root=tmp_path, env={"NVIDIA_API_KEY": "nvapi-test"})
    cloud = make_cloud_engine(s)
    assert isinstance(cloud, NIMEngine) and isinstance(make_local_engine(s), OllamaEngine)
    seen = {}

    def handler(req: httpx.Request):
        seen["url"], seen["auth"], seen["body"] = str(req.url), req.headers["authorization"], json.loads(req.content)
        return httpx.Response(200, json={"choices": [{"message": {"content": "[calm] Online."}}]})

    cloud._client = httpx.Client(base_url=cloud._host, transport=httpx.MockTransport(handler))
    r = TwoBrains(cloud=cloud, local=FakeEngine(), cloud_model=s.cloud_model, local_model="x", online=lambda: True).think([user("hi")])
    assert r.text == "[calm] Online."
    assert seen["url"] == "https://integrate.api.nvidia.com/v1/chat/completions"
    assert seen["auth"] == "Bearer nvapi-test"
    assert seen["body"]["model"] == "nvidia/nemotron-3.5-lightning-30b-a3b"
    assert seen["body"]["chat_template_kwargs"] == {"enable_thinking": False}


def test_real_ollama_engine_request_shape(tmp_path):
    s = load_settings(root=tmp_path, env={})
    local = make_local_engine(s)
    seen = {}

    def handler(req):
        seen["path"], seen["body"] = req.url.path, json.loads(req.content)
        return httpx.Response(200, json={"message": {"content": "Offline and fine."}, "done": True})

    local._client = httpx.Client(base_url=local._host, transport=httpx.MockTransport(handler))
    r = TwoBrains(cloud=None, local=local, cloud_model="x", local_model=s.local_model).think([user("hi")])
    assert r.text == "Offline and fine." and seen["path"] == "/api/chat"
    assert seen["body"]["model"] == "qwen3-vl:2b-instruct" and seen["body"]["think"] is False


def test_repeats_with_tags_and_sentence_cap():
    assert drop_repeats("[calm] Go now. [calm] Go now. Then rest.") == "[calm] Go now. Then rest."
    assert drop_repeats("A. B. C. D. E. F. <<todo: x>>", max_sentences=4) == "A. B. C. D. <<todo: x>>"
