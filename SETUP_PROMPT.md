# The Ultron setup prompt

Open the Claude desktop app, click **Code** at the top, make a new folder called `ultron`,
open it, and paste everything in the box below.

```text
Set up "Ray's Open Ultron" in this folder for me. I'm not a developer, so explain each step in one
simple sentence before you run it.

1. Clone https://github.com/raycfu/rays-open-ultron into this folder (into the current folder itself,
   not a subfolder). If the folder isn't empty, clone it into a subfolder called rays-open-ultron
   and work from there. Read README.md and .claude/skills/ultron/SKILL.md first, then follow the skill.
2. Check this is a Mac with Apple Silicon or Intel, and that git, uv and Node.js are installed.
   If one is missing, tell me exactly what to install and where to get it, then wait for me.
3. Install it with these commands, one at a time, asking me before each one:
   uv sync --python 3.12            (Ultron's Python side, which includes Stanford's OpenJarvis)
   cd face && npm install && cd ..  (the face app)
   bash scripts/get_ollama.sh       (a private copy of Ollama inside this folder, no admin password)
   bash scripts/get_model.sh        (the small offline model, about 2 GB, plus speech-to-text, 140 MB)
   cp -n .env.example .env          (the file where my keys go)
   The model download can take 10 minutes or more: run it in the background so it doesn't
   time out, and check on it until it says "Speech-to-text ready." If a download fails, retry it.
4. IMPORTANT: never ask me for passwords or API keys in this chat, and never print them.
   When keys are needed, open the .env file for me and tell me which line to fill in.
   I'll paste them into the file myself and save it.
5. Run: .venv/bin/ultron doctor
   Explain anything marked FIX in plain words and help me fix it.
6. Start Ultron by double-clicking "Start Ultron.command" (or: cd face && npm start).
   Remind me that macOS will ask for microphone access (say Allow), and that for
   "what's on my screen?" I need to give Screen Recording permission in
   System Settings > Privacy & Security (to Terminal if I started it by double-clicking
   "Start Ultron.command", then restart Ultron).
7. Finish with a short list of things I can say to test it:
   "Ultron, what time is it?", "Ultron, open Spotify and turn the volume down",
   "Ultron, remind me to call Sam at five", "Ultron, what's on my screen?",
   "Ultron, morning brief".

Never turn off ULTRON_ASK_BEFORE_ACTING. Don't install anything system-wide with sudo.
```

## What it does, in plain words

- Downloads Ultron and **OpenJarvis**, the free personal AI from Stanford that Ultron's brains run on.
- Puts a private copy of **Ollama** (the thing that runs the offline model) inside the `ultron` folder.
- Downloads the **offline model**, `qwen3-vl:2b-instruct`, about **1.9 GB**. It answers when you're
  offline and also reads your screen.
- Claude asks before every command. Read it, then click approve.
- Your keys go in the `.env` file, never in the chat.

## Then get your free key (optional)

1. Go to **build.nvidia.com** and make a free account.
2. Search for **Nemotron** and click **Get API Key**. It starts with `nvapi-`.
3. Paste it into `.env` after `NVIDIA_API_KEY=` and save.

It's free, but it has usage limits. Skip it and Ultron runs 100% on your Mac with the small model.
