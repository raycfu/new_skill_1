import json
import subprocess

import httpx

from ultron import voice_tags
from ultron.profile import load_profile, parse_profile
from ultron.config import load_settings
from ultron.tts import (ELEVENLABS_TTS_URL, FISH_TTS_URL, ElevenLabsTTS, FishAudioTTS, MacSayTTS, Voice,
                        voice_from_settings)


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


# --- ElevenLabs -----------------------------------------------------------


def eleven_client(seen, status=200):
    def handler(req):
        seen.append(dict(url=str(req.url), path=req.url.path, params=dict(req.url.params),
                         key=req.headers.get("xi-api-key"), body=json.loads(req.content)))
        if status != 200:
            return httpx.Response(status, json={"detail": {"status": "invalid_api_key"}})
        return httpx.Response(200, content=b"ID3eleven", headers={"content-type": "audio/mpeg"})
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_elevenlabs_request_shape():
    seen = []
    el = ElevenLabsTTS("el-key", "Voice123abc", "eleven_v4", client=eleven_client(seen))
    out = el.synth("[sarcastic] Oh, you're up. [whispers] Chase it. [laughs] [sighs] Fine.")
    assert out.audio == b"ID3eleven" and out.engine == "elevenlabs" and out.mime == "audio/mpeg"
    req = seen[0]
    assert ELEVENLABS_TTS_URL == "https://api.elevenlabs.io/v1/text-to-speech/{voice_id}"
    assert req["url"].startswith("https://api.elevenlabs.io/v1/text-to-speech/Voice123abc")
    assert req["path"] == "/v1/text-to-speech/Voice123abc"
    assert req["params"] == {"output_format": "mp3_44100_128"}
    assert req["key"] == "el-key"
    assert req["body"]["model_id"] == "eleven_v4"
    assert req["body"]["text"] == "[sarcastic] Oh, you're up. [whispers] Chase it. [laughs] [sighs] Fine."
    assert "el-key" not in repr(el)


def test_elevenlabs_gets_fish_style_tags_translated():
    seen = []
    el = ElevenLabsTTS("k", "v1", client=eleven_client(seen))
    t = voice_tags.parse_reply("[calm] Wait. [break] Now. [whispering] Quiet. [laughing] [emphasis] Done.")
    el.synth(t.speech)
    assert seen[0]["body"]["text"] == "[calm] Wait. [short pause] Now. [whispers] Quiet. [laughs] Done."


def test_elevenlabs_bad_voice_id_never_sent():
    seen = []
    el = ElevenLabsTTS("k", "../voices/x", client=eleven_client(seen))
    try:
        el.synth("Hi.")
        raise AssertionError("should fail")
    except RuntimeError:
        pass
    assert seen == []


def test_parse_reply_engine_aware():
    el = voice_tags.parse_reply("[whisper] a [laughs] b [break] c [emphasis] d [clear throat] e", engine="elevenlabs")
    assert el.speech == "[whispers] a [laughs] b [short pause] c d [clears throat] e"
    fish = voice_tags.parse_reply("[whispers] a [sighs] b [short pause] c [snorts] d", engine="fish")
    assert fish.speech == "[whispering] a [sighing] b [break] c d"
    assert el.display == "a b c d e"
    assert voice_tags.for_mac_say("[calm] Wait. [short pause] Now. [long pause] Go.") == \
        "Wait. [[slnc 350]] Now. [[slnc 700]] Go."


def test_tag_guide_follows_engine():
    assert "ElevenLabs" in voice_tags.tag_guide() and "[whispers]" in voice_tags.tag_guide()
    assert "Fish Audio" in voice_tags.tag_guide("fish") and "[whispering]" in voice_tags.tag_guide("fish")


def bad_fish(seen=None):
    def handler(r):
        if seen is not None:
            seen.append("fish")
        return httpx.Response(500, json={"message": "down"})
    return FishAudioTTS("k", "fv", client=httpx.Client(transport=httpx.MockTransport(handler)))


def ok_fish(seen):
    def handler(r):
        seen.append(json.loads(r.content)["text"])
        return httpx.Response(200, content=b"ID3fish", headers={"content-type": "audio/mpeg"})
    return FishAudioTTS("k", "fv", client=httpx.Client(transport=httpx.MockTransport(handler)))


def test_elevenlabs_first_when_all_work():
    rec, el_seen, fish_seen = [], [], []
    v = Voice(ok_fish(fish_seen), MacSayTTS("Ralph", runner=fake_say(rec)),
              ElevenLabsTTS("k", "ev", client=eleven_client(el_seen)))
    assert v.primary == "elevenlabs" and v.order() == ["elevenlabs", "fish", "say"]
    out = v.speak("[calm] Hello.")
    assert out.engine == "elevenlabs" and v.last_engine == "elevenlabs"
    assert fish_seen == [] and rec == []


def test_fallback_elevenlabs_to_fish_to_say():
    rec, el_seen, fish_seen = [], [], []
    v = Voice(ok_fish(fish_seen), MacSayTTS("Ralph", runner=fake_say(rec)),
              ElevenLabsTTS("k", "ev", client=eleven_client(el_seen, status=401)))
    out = v.speak("[whispers] Offline. [short pause] Still here.")
    assert out.engine == "fish" and len(el_seen) == 1
    assert fish_seen == ["[whispering] Offline. [break] Still here."]

    tried = []
    v = Voice(bad_fish(tried), MacSayTTS("Ralph", runner=fake_say(rec)),
              ElevenLabsTTS("k", "ev", client=eleven_client(el_seen, status=500)))
    out = v.speak("[calm] Offline. [short pause] Still here.")
    assert out.engine == "say" and tried == ["fish"]
    assert rec[-1][-1] == "Offline. [[slnc 350]] Still here."


def test_offline_elevenlabs_falls_back_to_say():
    rec = []

    def offline(req):
        raise httpx.ConnectError("no internet", request=req)

    v = Voice(None, MacSayTTS("Ralph", runner=fake_say(rec)),
              ElevenLabsTTS("k", "ev", client=httpx.Client(transport=httpx.MockTransport(offline))))
    assert v.speak("Hi.").engine == "say"


def test_profile_voice_id_and_missing_voice_id():
    el_seen, rec = [], []
    v = Voice(None, MacSayTTS("Ralph", runner=fake_say(rec)), ElevenLabsTTS("k", "", client=eleven_client(el_seen)))
    assert v.speak("Hi.").engine == "say" and el_seen == []  # no voice id anywhere: skip it
    assert v.speak("Hi.", elevenlabs_voice_id="FromProfile1").engine == "elevenlabs"
    assert el_seen[0]["path"] == "/v1/text-to-speech/FromProfile1"
    p = parse_profile("---\nelevenlabs_voice_id: abcEL # x\nfish_voice_id: f1\n---\nHi.")
    assert (p.elevenlabs_voice_id, p.fish_voice_id) == ("abcEL", "f1")


def test_explicit_engine_order():
    rec = []
    say = MacSayTTS("Ralph", runner=fake_say(rec))
    el = ElevenLabsTTS("k", "ev", client=eleven_client([]))
    fish = ok_fish([])
    assert Voice(fish, say, el, prefer="fish").order() == ["fish", "elevenlabs", "say"]
    assert Voice(fish, say, el, prefer="say").order() == ["say"]
    assert Voice(fish, say, el, prefer="elevenlabs").order() == ["elevenlabs", "fish", "say"]
    assert Voice(None, None, None).primary == "none"


def test_voice_from_settings_picks_engine(tmp_path):
    s = load_settings(root=tmp_path, env={"ELEVENLABS_API_KEY": "e", "ELEVENLABS_VOICE_ID": "v",
                                          "FISH_API_KEY": "f", "FISH_VOICE_ID": "fv"})
    v = voice_from_settings(s)
    assert v.elevenlabs.model == "eleven_v4" and v.fish is not None and v.primary == "elevenlabs"
    s = load_settings(root=tmp_path, env={"FISH_API_KEY": "f", "FISH_VOICE_ID": "fv"})
    v = voice_from_settings(s)
    assert v.elevenlabs is None and v.primary == "fish"
