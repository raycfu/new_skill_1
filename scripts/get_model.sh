#!/usr/bin/env bash
# Downloads Ultron's private brain (about 2 GB) and the local speech-to-text model (about 140 MB).
# Both are saved inside this folder and work with the Wi-Fi off afterwards.
set -euo pipefail
cd "$(dirname "$0")/.."
MODEL="$(grep -E '^\s*ULTRON_LOCAL_MODEL\s*=' .env 2>/dev/null | tail -1 | cut -d= -f2- | tr -d ' "' || true)"
MODEL="${MODEL:-qwen3-vl:2b-instruct}"
export OLLAMA_HOST=127.0.0.1:11434
STARTED=""
if curl -s --max-time 2 http://127.0.0.1:11434/api/version >/dev/null; then
  # the Ollama app (or Ultron) is already running: use it
  OLLAMA_BIN="$(command -v ollama || echo .local/ollama/ollama)"
else
  [ -x .local/ollama/ollama ] || bash scripts/get_ollama.sh
  mkdir -p data
  OLLAMA_MODELS="$PWD/.local/models" nohup .local/ollama/ollama serve > data/ollama.log 2>&1 &
  STARTED=$!
  for _ in $(seq 1 20); do curl -s --max-time 1 http://127.0.0.1:11434/api/version >/dev/null && break; sleep 1; done
  OLLAMA_BIN=.local/ollama/ollama
fi
# stop the copy of Ollama we started (Ultron starts it again when it needs it)
cleanup() { if [ -n "$STARTED" ]; then kill "$STARTED" 2>/dev/null || true; fi; }
trap cleanup EXIT
echo "Downloading the private brain: ${MODEL} (about 2 GB, one time)..."
ok=""
for i in 1 2 3 4 5; do
  if "$OLLAMA_BIN" pull "$MODEL"; then ok=1; break; fi
  echo "Network hiccup, retrying ($i of 5)..."; sleep 5
done
[ -n "$ok" ] || { echo "The download kept failing. Check your internet and run: bash scripts/get_model.sh"; exit 1; }
echo "Downloading local speech-to-text (Whisper base.en, about 140 MB)..."
.venv/bin/python -c "from ultron.ears import LocalEars; from pathlib import Path; e = LocalEars('base.en', Path('.local/whisper')); e.warm_up(); print('Speech-to-text ready.')"
