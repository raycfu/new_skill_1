---
name: ultron
description: Installs, checks and starts Ray's Open Ultron (a desktop AI assistant with a floating red face, a voice, hands on macOS, a brain sorted into departments, a morning brief and nag list), built on Stanford's OpenJarvis. Use when the user types /ultron, or asks to install, set up, fix, update or start Ultron.
---

# Ultron: install it step by step

You are installing Ray's Open Ultron for someone who doesn't code. Before each step, say in one
plain sentence what it does. Ask before running each command.

## Hard rules (never break these)

- NEVER ask for passwords or API keys in the chat, and never print them. Keys go in `.env`,
  which the user edits and saves themselves. If you need a key, open `.env` and point at the line.
- Never use `sudo` or install anything system-wide. Everything lives in the ultron folder.
- Never set `ULTRON_ASK_BEFORE_ACTING=false`. Ultron must wait for a "yes" before it sends an
  email, deletes anything, buys anything or shuts down the computer.
- Don't paste the user's private data (emails, brain files) back into the chat unless they ask.

## Step 0: get the code

If `pyproject.toml` and `face/` are not in the current folder, clone the repo into it:
`git clone https://github.com/raycfu/rays-open-ultron .` (the folder must be empty), or into
`./rays-open-ultron` and `cd` there.

## Step 1: check the Mac

- `uname -s` must be `Darwin`. Ultron's face and hands are built for macOS.
- `git --version`, `uv --version`, `node --version`. If one is missing, tell the user where to
  get it (Apple command line tools: `xcode-select --install`; uv: docs.astral.sh/uv; Node.js
  LTS: nodejs.org) and wait.

## Step 2: install (one command at a time)

1. `uv sync --python 3.12` (Ultron's Python side, including the `openjarvis` package)
2. `cd face && npm install && node node_modules/electron/install.js && cd ..` (the face app)
3. `bash scripts/get_ollama.sh` (a private copy of Ollama in `.local/`, checksum verified;
   skipped if the Ollama app is already running)
4. `bash scripts/get_model.sh` (the offline model `qwen3-vl:2b-instruct`, about 1.9 GB, and
   Whisper `base.en` for local speech-to-text, about 140 MB). This can take 10+ minutes: run it
   in the background so your command timeout doesn't kill it, and check until it prints
   "Speech-to-text ready." Retry if the network drops (it picks up where it stopped).
5. `[ -f .env ] || cp .env.example .env`

Or run them all with `bash scripts/install.sh` (same steps; run it in the background too).

## Step 3: keys (the user does this, not you)

Open `.env` and explain each optional line:
- `NVIDIA_API_KEY`: build.nvidia.com > search Nemotron > Get API Key. Free with usage limits.
  Empty = everything stays on the Mac.
- `ELEVENLABS_API_KEY` + `ELEVENLABS_VOICE_ID`: Ultron's voice (ElevenLabs). elevenlabs.io > sign up >
  Developers > API keys > Create API key. Then Voice Library > pick a deep robotic voice (not a
  clone of a real actor) > add it > copy its voice ID. `ELEVENLABS_MODEL=eleven_v4` reads the
  emotion tags. Empty = the free macOS voice.
- Or any voice AI tool, like Fish Audio: `FISH_API_KEY` + `FISH_VOICE_ID` (fish.audio API key and
  a library voice id). With both keys ElevenLabs speaks first and Fish is the backup;
  `ULTRON_VOICE_ENGINE=fish` makes Fish speak first.
- `GMAIL_ADDRESS` + `GMAIL_APP_PASSWORD`: a Google app password, never the real password.
- `GOOGLE_CALENDAR_ICS`: Google Calendar > Settings > Integrate calendar > secret iCal address.
Wait until they say they've saved it.

## Step 4: check

Run `.venv/bin/ultron doctor`. Explain every `FIX` line in plain words and fix it together.
Then `.venv/bin/python -m pytest -q` and `cd face && npm test` (no keys or internet needed).

## Step 5: start and test

- Start: double-click `Start Ultron.command`, or `cd face && npm start`.
- macOS asks for the microphone: Allow. For "what's on my screen?", give Screen Recording
  permission to the app that started Ultron (System Settings > Privacy & Security): that's
  Terminal when you double-click `Start Ultron.command`. Then restart Ultron.
- Try: "Ultron, what time is it?" / "Ultron, open Spotify and turn the volume down" /
  "Ultron, remind me to call Sam at five" / "Ultron, what's on my screen?" / click
  MORNING BRIEF.
- Typing works too: `.venv/bin/ultron ask "open Spotify"`.

## Step 6: optional extras

- Brain: follow `BRAIN_PROMPT.md` (Claude reads Google Drive through its connector and writes
  Ultron's department files in `data/brain/`).
- Voice: edit `voice_profile.md`. Jarvis instead: set `ULTRON_VOICE_PROFILE=ultron_jarvis_profile.md`.
- Face: see `FACE_PROMPT.md`. Re-render screenshots with `cd face && npm run screenshots`.

## If something breaks

See `docs/TROUBLESHOOTING.md`. Logs: `data/ultron.log`, `data/server.log`, `data/ollama.log`
(they never contain keys).
