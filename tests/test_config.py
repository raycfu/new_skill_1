from ultron.config import RedactingFilter, load_settings, redact
import logging


def test_defaults_without_env(tmp_path):
    s = load_settings(root=tmp_path, env={})
    assert s.cloud_model == "nvidia/nemotron-3.5-lightning-30b-a3b"
    assert s.local_model == "qwen3-vl:2b-instruct"
    assert s.vision_model == s.local_model
    assert s.ask_before_acting is True
    assert not s.has_cloud_brain and not s.has_fish and not s.has_gmail
    assert not s.has_elevenlabs and s.voice_engine == "say" and s.elevenlabs_model == "eleven_v4"


def test_env_file_and_placeholders(tmp_path):
    (tmp_path / ".env").write_text("NVIDIA_API_KEY=paste-your-key-here\nFISH_API_KEY=fish-secret-123\n"
                                   "FISH_VOICE_ID=abc\nGMAIL_APP_PASSWORD=abcd efgh ijkl mnop\n")
    s = load_settings(root=tmp_path, env={})
    assert s.nvidia_api_key == ""  # placeholder means "not set"
    assert s.has_fish
    assert s.gmail_app_password == "abcdefghijklmnop"


def test_secrets_never_in_repr_or_logs(tmp_path):
    s = load_settings(root=tmp_path, env={"NVIDIA_API_KEY": "nvapi-SUPERSECRET", "GMAIL_APP_PASSWORD": "pw-secret-9",
                                          "ELEVENLABS_API_KEY": "sk_ELEVENSECRET"})
    assert "SUPERSECRET" not in repr(s) and "ELEVENSECRET" not in repr(s)
    assert redact("key=nvapi-SUPERSECRET pw=pw-secret-9 el=sk_ELEVENSECRET", s) == "key=**** pw=**** el=****"
    rec = logging.LogRecord("x", logging.INFO, __file__, 1, "using %s %s", ("nvapi-SUPERSECRET", "sk_ELEVENSECRET"), None)
    RedactingFilter(s).filter(rec)
    assert "SUPERSECRET" not in rec.getMessage() and "ELEVENSECRET" not in rec.getMessage()


def test_voice_engine_auto_and_explicit(tmp_path):
    def engine(**env):
        return load_settings(root=tmp_path, env=env).voice_engine
    assert engine() == "say"
    assert engine(FISH_API_KEY="f") == "fish"
    assert engine(ELEVENLABS_API_KEY="e", FISH_API_KEY="f") == "elevenlabs"
    assert engine(ULTRON_VOICE_ENGINE="fish", ELEVENLABS_API_KEY="e", FISH_API_KEY="f") == "fish"
    assert engine(ULTRON_VOICE_ENGINE="say", ELEVENLABS_API_KEY="e") == "say"
    # named engine without its key: same order as auto
    assert engine(ULTRON_VOICE_ENGINE="elevenlabs", FISH_API_KEY="f") == "fish"
    assert engine(ULTRON_VOICE_ENGINE="nonsense", ELEVENLABS_API_KEY="e") == "elevenlabs"
    s = load_settings(root=tmp_path, env={"ELEVENLABS_API_KEY": "e", "ELEVENLABS_VOICE_ID": "v1",
                                          "ELEVENLABS_MODEL": "eleven_v3"})
    assert s.has_elevenlabs and s.elevenlabs_model == "eleven_v3"


def test_ask_before_acting_switch(tmp_path):
    assert load_settings(root=tmp_path, env={"ULTRON_ASK_BEFORE_ACTING": "false"}).ask_before_acting is False
    assert load_settings(root=tmp_path, env={"ULTRON_ASK_BEFORE_ACTING": "maybe"}).ask_before_acting is True
