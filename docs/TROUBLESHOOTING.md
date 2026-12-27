# When something breaks

Run `.venv/bin/ultron doctor` first. It tells you what's missing in plain words.

| What you see | What to do |
|---|---|
| The face says **DEMO MODE · NO SERVER** | The server didn't start. Run `.venv/bin/ultron serve` in Terminal and read the error. Logs: `data/server.log`. |
| It doesn't react to "Ultron" | Check the label under the brain name says `SAY "ULTRON"`, not `NO MIC`. System Settings > Privacy & Security > Microphone: allow Ultron (Electron). Say "Ultron" first, clearly, then your question. Or click the face and just talk. |
| "I can't see your screen yet" or "I couldn't take a screenshot" | System Settings > Privacy & Security > Screen Recording: allow the app that started Ultron (Terminal if you double-clicked `Start Ultron.command`, otherwise Electron). Then quit and restart Ultron. |
| "Port 8765 is already in use" | Ultron is probably already running: look for the face, or right-click it > Quit. If another app uses that port, put `ULTRON_PORT=8766` in `.env`. |
| The nag list has weird tasks in it | Say "drop the ... thing", or delete `data/tasks.json` to start the list fresh. |
| Ollama keeps running after you quit Ultron | That's the offline model's runtime. It frees the model's memory after 5 minutes by itself. To stop it now: Activity Monitor > search "ollama" > Quit. |
| The install stopped halfway | Run the same command again. Every script is safe to re-run, and the model download picks up where it stopped. |
| "The private brain isn't running" | Run `bash scripts/get_ollama.sh` then `bash scripts/get_model.sh`. If you have the Ollama app, open it. |
| The first offline answer is slow | Normal. The small model loads into memory once (a few seconds on a new Mac, longer on older ones), then it's quick. |
| ElevenLabs voice doesn't play, you hear the Mac voice | Check `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID` in `.env` (run `ultron doctor`). The voice must be added to your ElevenLabs voices, and the free plan has a monthly character limit. With no internet Ultron uses the Mac voice on purpose. |
| The emotion tags are read out loud or do nothing | Use `ELEVENLABS_MODEL=eleven_v4` (or `eleven_v3`): older ElevenLabs models don't read tags. |
| Fish Audio voice doesn't play, you hear the Mac voice | Check `FISH_API_KEY` and `FISH_VOICE_ID` in `.env`. If an ElevenLabs key is set too, ElevenLabs speaks first (or set `ULTRON_VOICE_ENGINE=fish`). |
| Nemotron stopped answering | You probably hit the free usage limit. Ultron uses the private brain until NVIDIA lets you back in. |
| Gmail: "I can't reach Gmail" | Use an app password (Google Account > Security > 2-Step Verification > App passwords), not your normal password. IMAP must be on in Gmail settings. |
| Calendar: "I can't reach your calendar" | Use the **secret** iCal address, not the public one. |
| `npm install` didn't download Electron | Run `cd face && node node_modules/electron/install.js`. |
| You want to start over | Quit Ultron, delete the `data/` folder (your brain, tasks and feedback are in there, so back it up first). |

Logs never contain your keys: `data/ultron.log`, `data/server.log`, `data/ollama.log`.
