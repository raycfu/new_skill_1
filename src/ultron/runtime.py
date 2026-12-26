"""Start the private brain's runtime (Ollama) if it isn't running yet.

The setup puts a copy of Ollama inside the ultron folder (.local/ollama),
so nothing needs admin rights and nothing is installed system-wide. If you
already have the Ollama app running, Ultron just uses that one.
"""

from __future__ import annotations

import logging
import os
import subprocess
import time
from pathlib import Path

import httpx

log = logging.getLogger(__name__)


def ollama_up(host: str, timeout: float = 1.5) -> bool:
    try:
        return httpx.get(f"{host.rstrip('/')}/api/version", timeout=timeout).status_code == 200
    except httpx.HTTPError:
        return False


def bundled_ollama(root: Path) -> Path:
    return root / ".local" / "ollama" / "ollama"


def models_dir(root: Path) -> Path:
    return root / ".local" / "models"


_started: list[subprocess.Popen] = []


def stop_started_ollama(timeout: float = 5.0) -> None:
    """Stop the copy of Ollama that Ultron started itself (never one you started)."""
    while _started:
        proc = _started.pop()
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout)
            except subprocess.TimeoutExpired:
                proc.kill()


def ensure_ollama(root: Path, host: str, wait: float = 20.0) -> str:
    """Return 'running', 'started' or 'missing'."""
    if ollama_up(host):
        return "running"
    exe = bundled_ollama(root)
    if not exe.exists():
        return "missing"
    env = dict(os.environ)
    env["OLLAMA_MODELS"] = str(models_dir(root))
    env["OLLAMA_HOST"] = host.replace("http://", "").replace("https://", "")
    log_path = root / "data" / "ollama.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open("ab") as out:
        _started.append(subprocess.Popen([str(exe), "serve"], env=env, stdout=out, stderr=out,
                                         start_new_session=True))
    deadline = time.monotonic() + wait
    while time.monotonic() < deadline:
        if ollama_up(host):
            return "started"
        time.sleep(0.5)
    return "missing"


def model_on_disk(root: Path, model: str) -> bool:
    """Is the model already downloaded into .local/models (works when Ollama is stopped)?"""
    name, _, tag = model.partition(":")
    if "/" not in name:
        name = f"library/{name}"
    return (models_dir(root) / "manifests" / "registry.ollama.ai" / name / (tag or "latest")).is_file()


def model_installed(host: str, model: str) -> bool:
    try:
        tags = httpx.get(f"{host.rstrip('/')}/api/tags", timeout=3).json().get("models", [])
    except (httpx.HTTPError, ValueError):
        return False
    names = {t.get("name", "") for t in tags}
    return model in names or f"{model}:latest" in names
