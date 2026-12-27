"""The files a viewer pastes or reads must exist and keep their safety promises."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read(name):
    return (ROOT / name).read_text()


def test_viewer_files_exist():
    for f in ["README.md", "SETUP_PROMPT.md", "FACE_PROMPT.md", "BRAIN_PROMPT.md", "voice_profile.md",
              "ultron_jarvis_profile.md", ".env.example", "LICENSE", "NOTICE", ".claude/skills/ultron/SKILL.md",
              "docs/TROUBLESHOOTING.md", "Start Ultron.command"]:
        assert (ROOT / f).is_file(), f


def test_prompts_never_ask_for_keys_in_chat():
    assert "never ask me for passwords or API keys in this chat" in read("SETUP_PROMPT.md")
    skill = read(".claude/skills/ultron/SKILL.md")
    assert skill.startswith("---\nname: ultron\n")
    assert "NEVER ask for passwords or API keys in the chat" in skill


def test_env_example_has_no_secrets_and_gate_on():
    env = read(".env.example")
    for line in env.splitlines():
        if line.startswith(("NVIDIA_API_KEY=", "ELEVENLABS_API_KEY=", "ELEVENLABS_VOICE_ID=", "FISH_API_KEY=",
                            "GMAIL_APP_PASSWORD=", "GOOGLE_CALENDAR_ICS=")):
            assert line.endswith("="), line
    assert "ULTRON_ASK_BEFORE_ACTING=true" in env


def test_gitignore_covers_private_stuff():
    gi = read(".gitignore")
    for pat in [".env", ".local/", "_upstream/", "data/", "node_modules/"]:
        assert pat in gi


def test_credits_and_original_face():
    readme, notice = read("README.md"), read("NOTICE")
    assert "OpenJarvis" in readme and "Open Ultron" in readme
    assert "not\nMarvel" in notice and "Stanford" in notice
    assert "Drive" in read("BRAIN_PROMPT.md") and "Leave no page unturned." in read("BRAIN_PROMPT.md")


def test_docs_lead_with_elevenlabs_and_keep_fish_as_option():
    env = read(".env.example")
    assert env.index("ELEVENLABS_API_KEY=") < env.index("FISH_API_KEY=")
    assert "ULTRON_VOICE_ENGINE=auto" in env and "ELEVENLABS_MODEL=eleven_v4" in env
    for name in ["README.md", ".claude/skills/ultron/SKILL.md", "docs/TROUBLESHOOTING.md"]:
        text = read(name)
        assert "ElevenLabs" in text and "Fish Audio" in text, name
        assert text.index("ElevenLabs") < text.index("Fish Audio"), name
    assert "any voice AI tool, like Fish Audio" in read("README.md")
    for prof in ["voice_profile.md", "ultron_jarvis_profile.md"]:
        text = read(prof)
        assert "elevenlabs_voice_id:" in text and "fish_voice_id:" in text
        assert "Emotion tags (ElevenLabs" in text
