#!/usr/bin/env bash
# Installs Ray's Open Ultron on a Mac, step by step. Safe to run again.
# Never asks for passwords or API keys: you put those in the .env file yourself.
set -euo pipefail
cd "$(dirname "$0")/.."
say_step() { printf "\n==> %s\n" "$1"; }

say_step "1/6 Checking your Mac"
[ "$(uname -s)" = "Darwin" ] || { echo "Ultron's face and hands are built for macOS."; exit 1; }
command -v git >/dev/null || { echo "Install Apple's command line tools first: xcode-select --install"; exit 1; }
command -v uv >/dev/null || { echo "uv is missing. Install it from https://docs.astral.sh/uv/ then run this again."; exit 1; }
command -v node >/dev/null || { echo "Node.js is missing. Install the LTS version from https://nodejs.org then run this again."; exit 1; }

say_step "2/6 Installing Ultron's Python side (includes Stanford's OpenJarvis)"
uv sync --python 3.12

say_step "3/6 Installing the face app"
(cd face && npm install --no-fund --no-audit && node node_modules/electron/install.js)

say_step "4/6 Getting the offline brain runtime (Ollama, no admin needed)"
mkdir -p data
bash scripts/get_ollama.sh

say_step "5/6 Downloading the offline brain (about 2 GB) and local speech-to-text"
bash scripts/get_model.sh

say_step "6/6 Your keys file"
if [ ! -f .env ]; then cp .env.example .env; echo "Made .env from .env.example. Open it and paste your keys there (never in the chat)."; else echo ".env already exists, leaving it alone."; fi
chmod +x "Start Ultron.command"
.venv/bin/ultron doctor || true
echo; echo "Done. Double-click 'Start Ultron.command' (or run: cd face && npm start)."
