import json
import subprocess

import httpx

from ultron import voice_tags
from ultron.profile import load_profile, parse_profile
from ultron.tts import FISH_TTS_URL, FishAudioTTS, MacSayTTS, Voice


def test_tags_kept_converted_and_dropped():
    t = voice_tags.parse_reply("[sarcastic] Oh, you're up. (sighing) [made-up tag] Fine. [whisper] Chase it.")
    assert t.speech == "[sarcastic] Oh, you're up. [sighing] Fine. [whispering] Chase it."
    assert t.display == "Oh, you're up. Fine. Chase it."
    assert t.tags == ["sarcastic", "sighing", "whispering"]


def test_markers_todos_and_mood():
    t = voice_tags.parse_reply("[angry] Third day. Do the thumbnail.\n<<todo: finish the thumbnail>>")
    assert t.todos == ["finish the thumbnail"] and t.mood == "angry"
    assert "todo" not in t.speech and "<<" not in t.display


def test_tag_limit_and_markdown():
    t = voice_tags.parse_reply("**Bold** [calm] a [calm] b [calm] c [calm] d [calm] e", max_tags=2)
    assert t.speech.count("[calm]") == 2 and "*" not in t.speech


def test_mac_say_mapping():
    assert voice_tags.for_mac_say("[calm] Wait. [break] Now.") == "Wait. [[slnc 350]] Now."


def test_profile_frontmatter():
    p = parse_profile("---\nname: Jarvis\nfish_voice_id: abc123 # comment\nface: jarvis\n---\nBe polite.")
    assert (p.name, p.fish_voice_id, p.face, p.body) == ("Jarvis", "abc123", "jarvis", "Be polite.")
    assert load_profile.__doc__


def test_fish_request_shape():
    seen = {}

    def handler(req):
        seen.update(url=str(req.url), auth=req.headers["authorization"], model=req.headers["model"], body=json.loads(req.content))
        return httpx.Response(200, content=b"ID3fake", headers={"content-type": "audio/mpeg"})

    fish = FishAudioTTS("fish-key", "voice-123", "s3-pro", client=httpx.Client(transport=httpx.MockTransport(handler)))
    out = fish.synth("[calm] Hello.")
    assert out.audio == b"ID3fake" and out.engine == "fish"
    assert seen["url"] == FISH_TTS_URL == "https://api.fish.audio/v1/tts"
    assert seen["auth"] == "Bearer fish-key" and seen["model"] == "s3-pro"
    assert seen["body"]["reference_id"] == "voice-123" and seen["body"]["text"] == "[calm] Hello."


def fake_say(record):
    def run(cmd, **kw):
        record.append(cmd)
        out = cmd[cmd.index("-o") + 1]
        open(out, "wb").write(b"RIFFfake")
        return subprocess.CompletedProcess(cmd, 0, b"", b"")
    return run


def test_falls_back_to_mac_say_when_fish_fails():
    rec = []
    bad = FishAudioTTS("k", "v", client=httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(401, json={"message": "Invalid Token"}))))
    v = Voice(bad, MacSayTTS("Ralph", runner=fake_say(rec)))
    out = v.speak("[calm] Offline. [break] Still here.")
    assert out.engine == "say" and out.audio == b"RIFFfake"
    assert rec[0][:3] == ["say", "-v", "Ralph"] and rec[0][-1] == "Offline. [[slnc 350]] Still here."


def test_no_fish_key_uses_say_and_profile_voice_override():
    rec = []
    v = Voice(None, MacSayTTS("Ralph", runner=fake_say(rec)))
    v.speak("Hi.", say_voice="Daniel")
    assert rec[0][2] == "Daniel"
