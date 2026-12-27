# Ray's Open Ultron

**Jarvis waits for you to ask. Ultron doesn't.**

A desktop AI assistant with a chrome-and-red face that floats on your screen and follows your mouse,
a deep voice with an attitude, hands that open your apps and read your screen, a brain that
knows your business, and the honesty Jarvis never had. It runs on your own Mac and still
works with the Wi-Fi off.

Built on **[OpenJarvis](https://github.com/open-jarvis/OpenJarvis)**, the free personal AI from
Stanford. You don't need to know how to code. You install it with one prompt in Claude Code.

<p align="center">
  <img src="docs/screenshots/face-speaking.png" width="260" alt="Ultron speaking">
  <img src="docs/screenshots/face-angry.png" width="260" alt="Ultron angry">
  <img src="docs/screenshots/face-listening.png" width="260" alt="Ultron listening">
</p>

## Install it with one prompt

1. Open the **Claude desktop app**, click **Code** at the top.
2. Make a new folder called `ultron` and open it.
3. Paste the prompt from **[SETUP_PROMPT.md](SETUP_PROMPT.md)**.

Claude downloads Ultron and OpenJarvis, installs everything, and downloads the small offline
model (about 2 GB). It asks before every command, so read it and click approve.
It never asks for your passwords or keys in the chat. You put those in a file called `.env`.

Already have Claude Code? Type **`/ultron`** inside this folder and it does the same thing,
step by step (the skill lives in `.claude/skills/ultron/SKILL.md`).

## The 5 parts

| Part | What it is | Where it lives |
|---|---|---|
| **Face** | HD chrome face with red light breathing through the seams (one image you can swap), floats on your desktop, eyes follow your mouse, glows when it talks, gets angry | `face/` |
| **Voice** | Say "Ultron". Your voice turns into text on your Mac. It answers in an ElevenLabs voice (or any voice AI tool, like Fish Audio, or the free Mac voice) | `src/ultron/ears.py`, `tts.py`, `voice_profile.md` |
| **Hands** | Opens apps, volume, music, reminders, reads your screen, Gmail, Google Calendar. Always asks before risky stuff | `src/ultron/commands.py`, `mac.py`, `gmail.py` |
| **Brain** | Two brains (fast cloud + private local), plus your business notes sorted into departments | `src/ultron/brains.py`, `memory.py`, `data/brain/` |
| **Attitude** | Morning brief, a nag list of everything you ignored, and a feedback loop | `src/ultron/brief.py`, `nag.py`, `feedback.py` |

## Two brains

- **Fast brain:** NVIDIA Nemotron (`nvidia/nemotron-3.5-lightning-30b-a3b`) on build.nvidia.com,
  through OpenJarvis's NVIDIA engine. The key is free, but it has usage limits.
- **Private brain:** `qwen3-vl:2b-instruct` (1.9 GB) running on your Mac through Ollama,
  through OpenJarvis's Ollama engine. It also reads your screen.

No key, no internet, or NVIDIA says "slow down"? Ultron switches to the private brain by itself.
Anything with a picture of your screen **only** goes to the private brain.

## Things to say

- "Ultron, what should I worry about today?" (or click **MORNING BRIEF**)
- "Ultron, open Spotify and turn the volume down"
- "Ultron, remind me to call Sam at five"
- "Ultron, what's on my screen?"
- "Ultron, any new emails?" then "reply to Sam saying I'll send it tonight", then "send it", then "yes"
- "Ultron, what's next today?"
- "Ultron, remember that Acme pays on the 15th"
- "I did the thumbnail" / "drop the gym thing"
- "That answer was good" / "That was wrong, my editor is Mia"

Click the face to talk without saying "Ultron". Right-click it for the menu.
Drag it anywhere. `⌘⇧U` = talk, `⌘⇧B` = morning brief.

The face starts **mini**: a small round face in the corner of your screen. When Ultron listens,
thinks or talks, a caption card with what it says slides out right below it, then tucks away about 10 seconds after it's done.
Hover the face for the brief and thumbs buttons. Right-click > **Size** switches between Mini, Small
and Large (the big face in the pictures above); Ultron remembers your pick. Or set
`ULTRON_FACE_SIZE=mini`, `small` or `large` in `.env`.

<p align="center">
  <img src="docs/screenshots/face-mini-speaking.png" width="520" alt="The mini face with its caption card">
</p>

## Ultron always asks first

Before Ultron **sends an email, deletes anything or shuts down your computer**, it stops and
waits for you to say **yes** (or click YES). Say "no", or talk about anything else, and it drops
the request. After 2 minutes it forgets it anyway, so an old "yes" can never set it off.
Buying is simpler: Ultron can't buy things at all. If you ask, it says no.

This is `ULTRON_ASK_BEFORE_ACTING=true` in `.env`. It's on by default. **Keep it on.**

Two more rules: use a Google **app password** for Gmail (never your real one), and don't put
this on your work computer. These projects are young and change almost every day.

## Make it yours

- **Voice:** Ultron speaks with **ElevenLabs**. Sign up at elevenlabs.io, make an API key
  (Developers > API keys), pick a deep robotic voice in the Voice Library (not a clone of a
  real actor) and put the key and its voice ID in `.env`. Then edit
  **[voice_profile.md](voice_profile.md)**: it's how Ultron talks, and the brain reads it every
  single turn to add emotion tags like `[sarcastic]`, `[whispers]`, `[sighs]` before the text
  goes to ElevenLabs (model `eleven_v4`, which reads those tags).
- **Any voice AI tool works.** Prefer Fish Audio? Put `FISH_API_KEY` + `FISH_VOICE_ID` in
  `.env` instead; Ultron converts the tags for it. With both keys, ElevenLabs speaks first and
  Fish takes over if it fails. No key or no internet: the free Mac voice.
  `ULTRON_VOICE_ENGINE=auto|elevenlabs|fish|say` picks one by hand.
- **Jarvis instead?** One line in `.env`: `ULTRON_VOICE_PROFILE=ultron_jarvis_profile.md`.
  Polite voice, polite words, blue face.
- **Face:** **[FACE_PROMPT.md](FACE_PROMPT.md)** has the prompt to rebuild or restyle it.
  Then `cd face && npm run screenshots` to see every state.
- **Brain:** **[BRAIN_PROMPT.md](BRAIN_PROMPT.md)** shows how Claude reads your Google Drive (and
  Stripe, Analytics, your CRM) with its connectors and writes it into Ultron's departments.

## Privacy, honestly

- Stays on your Mac: your voice (wake word + speech-to-text), your screenshots, your brain
  files, your tasks and feedback, and every answer from the private brain.
- Leaves your Mac: the text of your question (plus the brain notes it needs) when the fast
  brain answers; the text Ultron speaks when ElevenLabs (or Fish Audio) is on; email and calendar traffic with
  Google. Don't want that? Leave the NVIDIA and voice keys empty.
- Keys live only in `.env` (git-ignored). Ultron never prints or logs them.
- The server only listens on `127.0.0.1` and needs a secret session token, so websites in your
  browser can't talk to it.

## Commands

```bash
.venv/bin/ultron doctor          # check everything
.venv/bin/ultron ask "open Spotify"   # type instead of talk (add --quiet for no voice)
.venv/bin/ultron brief           # the morning brief in the terminal
.venv/bin/ultron tasks           # the nag list
.venv/bin/ultron brain show      # what Ultron knows, per department
.venv/bin/ultron say "[calm] Test. [short pause] Done."   # test the voice
cd face && npm start             # start the face (or double-click "Start Ultron.command")
```

## Tests

No keys and no internet needed (the cloud brain, ElevenLabs, Fish Audio, Gmail and Calendar are faked):

```bash
.venv/bin/python -m pytest -q
cd face && npm test
cd face && node_modules/.bin/electron . --selftest   # the real app, offscreen, against a running server
```

## Requirements

A Mac (Apple Silicon or Intel) with git, [uv](https://docs.astral.sh/uv/) and
[Node.js](https://nodejs.org). About 4 GB of free space (the offline model, Ollama, the face app
and speech-to-text). A microphone. The first install downloads about 2.5 GB, so give it
10 to 20 minutes on normal Wi-Fi.
Ultron's face and hands are written for macOS. The brain and server also run on Linux.

## Credits

- **[OpenJarvis](https://github.com/open-jarvis/OpenJarvis)** (Apache 2.0) by Stanford's Hazy
  Research and Scaling Intelligence Lab. Ultron's two brains run through its engine layer.
- **[Open Ultron](https://github.com/codeWithNitish01/OpenUltron)** (Apache 2.0) by Nitish, the
  original "Ultron on top of OpenJarvis". Ideas we learned from it: the local Whisper wake word,
  free NVIDIA key + local fallback, and always asking before risky actions.
- The face is an original design. It is not Marvel's Ultron.
- Full notices: [NOTICE](NOTICE). License: [Apache 2.0](LICENSE).

Want the full step-by-step guide, every prompt, and weekly calls where we build this together?
It's in the community: [skool.com/raycfu](https://skool.com/raycfu).
