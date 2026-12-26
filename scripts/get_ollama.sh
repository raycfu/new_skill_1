#!/usr/bin/env bash
# Puts a private copy of Ollama (the runtime for Ultron's offline brain) inside this folder.
# No admin password, nothing installed system-wide. If you already run the Ollama app, this is skipped.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="${OLLAMA_VERSION:-v0.40.26}"
if curl -s --max-time 2 http://127.0.0.1:11434/api/version >/dev/null 2>&1; then
  echo "Ollama is already running on this Mac. Ultron will use it."; exit 0
fi
if [ -x .local/ollama/ollama ]; then echo "Ollama is already in .local/ollama"; exit 0; fi
[ "$(uname -s)" = "Darwin" ] || { echo "This script is for macOS. On Linux/Windows install Ollama from ollama.com/download"; exit 1; }
mkdir -p .local/ollama .local/models
cd .local/ollama
base="https://github.com/ollama/ollama/releases/download/${VERSION}"
echo "Downloading Ollama ${VERSION} (about 200 MB)..."
curl -fL --retry 5 -o ollama-darwin.tgz "${base}/ollama-darwin.tgz"
curl -fsSL --retry 5 -o sha256sum.txt "${base}/sha256sum.txt"
expected="$(grep ' ./ollama-darwin.tgz$\| ollama-darwin.tgz$' sha256sum.txt | awk '{print $1}' | head -1)"
actual="$(shasum -a 256 ollama-darwin.tgz | awk '{print $1}')"
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then echo "Checksum did not match. Stopping."; rm -f ollama-darwin.tgz; exit 1; fi
tar xzf ollama-darwin.tgz && rm ollama-darwin.tgz
echo "Ollama is ready in .local/ollama (checksum verified)."
