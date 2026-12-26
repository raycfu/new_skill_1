"""Ultron's two brains, built on OpenJarvis's engine layer.

* The **fast brain** is NVIDIA Nemotron on build.nvidia.com, called through
  OpenJarvis's ``NIMEngine`` (an OpenAI-compatible endpoint).
* The **private brain** is a small model on this Mac, called through
  OpenJarvis's ``OllamaEngine``.

If there is no NVIDIA key, or the internet is down, or NVIDIA errors or
rate-limits us, Ultron answers with the private brain by itself.
Anything with a picture in it (your screen) only ever goes to the private brain.
"""

from __future__ import annotations

import logging
import os
import re
import socket
import time
from dataclasses import dataclass
from typing import Callable, Protocol, Sequence
from urllib.parse import urlparse

from openjarvis.core.types import Message, Role

from .config import Settings

log = logging.getLogger(__name__)

_THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_SENTENCE = re.compile(r"(?<=[.!?])\s+")


def strip_reasoning(text: str) -> str:
    """Remove hidden <think> blocks some models leak into the answer."""
    text = _THINK_RE.sub("", text or "")
    if "</think>" in text:  # an unclosed opening tag was cut off
        text = text.split("</think>", 1)[1]
    return text.strip()


def drop_repeats(text: str, max_sentences: int | None = None) -> str:
    """Small local models sometimes loop. Keep each sentence once (and at most N sentences)."""
    seen: set[str] = set()
    out: list[str] = []
    for sent in _SENTENCE.split(text.strip()):
        if max_sentences and len(out) >= max_sentences and not sent.lstrip().startswith("<<"):
            continue
        key = re.sub(r"[^a-z0-9]", "", re.sub(r"\[[^\]]*\]", "", sent.lower()))
        if key and key in seen:
            continue
        seen.add(key)
        out.append(sent)
    return " ".join(out).strip()


class Engine(Protocol):
    """The slice of an OpenJarvis InferenceEngine that Ultron uses."""

    def generate(self, messages: Sequence[Message], *, model: str, temperature: float = 0.7,
                 max_tokens: int = 1024, **kwargs: object) -> dict: ...


@dataclass
class BrainReply:
    text: str
    brain: str  # "cloud" or "local"
    seconds: float
    fell_back: bool = False
    reason: str = ""


class BrainUnavailable(RuntimeError):
    """Neither brain could answer."""


def internet_check(host: str, timeout: float = 1.5) -> bool:
    """True if we can open a TCP connection to the cloud brain's host."""
    parsed = urlparse(host if "://" in host else f"https://{host}")
    try:
        with socket.create_connection((parsed.hostname or host, parsed.port or 443), timeout=timeout):
            return True
    except OSError:
        return False


class CachedCheck:
    """Remember the last internet check for a few seconds so we don't re-check every turn."""

    def __init__(self, check: Callable[[], bool], ttl: float = 15.0,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._check, self._ttl, self._clock = check, ttl, clock
        self._value: bool | None = None
        self._at = 0.0

    def __call__(self) -> bool:
        now = self._clock()
        if self._value is None or now - self._at > self._ttl:
            self._value = bool(self._check())
            self._at = now
        return self._value

    def mark_down(self) -> None:
        self._value, self._at = False, self._clock()


def make_cloud_engine(settings: Settings) -> Engine | None:
    """OpenJarvis NIMEngine pointed at build.nvidia.com, or None if there is no key."""
    if not settings.has_cloud_brain:
        return None
    from openjarvis.engine.nim import NIMEngine

    # NIMEngine reads its key from the environment of this process only.
    os.environ["NIM_API_KEY"] = settings.nvidia_api_key
    # Short timeout: if NVIDIA is slow or stuck, the private brain answers instead of
    # leaving you waiting 30 seconds.
    return NIMEngine(host=settings.nvidia_host, timeout=settings.cloud_timeout)


def make_local_engine(settings: Settings) -> Engine:
    from openjarvis.engine.ollama import OllamaEngine

    return OllamaEngine(host=settings.ollama_host, timeout=300.0)


class TwoBrains:
    """Pick the fast cloud brain when it's there, fall back to the private one when it isn't."""

    def __init__(
        self,
        *,
        cloud: Engine | None,
        local: Engine,
        cloud_model: str,
        local_model: str,
        vision_model: str | None = None,
        online: Callable[[], bool] | None = None,
        clock: Callable[[], float] = time.monotonic,
        cooldown: float = 60.0,
    ) -> None:
        self.cloud, self.local = cloud, local
        self.cloud_model, self.local_model = cloud_model, local_model
        self.vision_model = vision_model or local_model
        self._online = online or (lambda: True)
        self._clock = clock
        self._cooldown = cooldown
        self._cloud_down_until = 0.0
        self.last_brain = "none"

    @classmethod
    def from_settings(cls, settings: Settings) -> "TwoBrains":
        check = CachedCheck(lambda: internet_check(settings.nvidia_host))
        brains = cls(
            cloud=make_cloud_engine(settings),
            local=make_local_engine(settings),
            cloud_model=settings.cloud_model,
            local_model=settings.local_model,
            vision_model=settings.vision_model,
            online=check,
        )
        brains._check = check  # type: ignore[attr-defined]
        return brains

    # -- status --------------------------------------------------------
    def cloud_ready(self) -> bool:
        return (
            self.cloud is not None
            and self._clock() >= self._cloud_down_until
            and self._online()
        )

    def which(self) -> str:
        return "cloud" if self.cloud_ready() else "local"

    # -- thinking ------------------------------------------------------
    def think(
        self,
        messages: Sequence[Message],
        *,
        max_tokens: int = 400,
        temperature: float = 0.6,
        prefer: str = "auto",
    ) -> BrainReply:
        """Answer with the cloud brain if we can, otherwise the private brain."""
        reason = ""
        if prefer != "local" and self.cloud is not None:
            if self.cloud_ready():
                started = self._clock()
                try:
                    out = self.cloud.generate(
                        messages,
                        model=self.cloud_model,
                        temperature=temperature,
                        max_tokens=max_tokens,
                        # Nemotron: no hidden reasoning, we want a short spoken answer.
                        chat_template_kwargs={"enable_thinking": False},
                    )
                    text = strip_reasoning(str(out.get("content", "")))
                    if text:
                        self.last_brain = "cloud"
                        return BrainReply(text, "cloud", self._clock() - started)
                    reason = "cloud brain gave an empty answer"
                except Exception as exc:  # network down, 429 rate limit, 5xx...
                    reason = f"cloud brain failed ({type(exc).__name__})"
                    log.warning("Cloud brain failed, using the private brain: %s", type(exc).__name__)
                    self._cloud_down_until = self._clock() + self._cooldown
                    mark = getattr(self._online, "mark_down", None)
                    if callable(mark) and isinstance(exc, OSError):
                        mark()
            else:
                reason = "offline or cooling down"
        elif self.cloud is None:
            reason = "no NVIDIA key"

        started = self._clock()
        try:
            out = self.local.generate(
                messages, model=self.local_model, temperature=temperature,
                max_tokens=min(max_tokens, 260), think=False, repetition_penalty=1.15,
            )
        except Exception as exc:
            raise BrainUnavailable(
                "The private brain isn't running. Start Ollama (the setup does this for you) "
                f"and check the model '{self.local_model}' is downloaded."
            ) from exc
        self.last_brain = "local"
        return BrainReply(
            drop_repeats(strip_reasoning(str(out.get("content", "")))),
            "local",
            self._clock() - started,
            fell_back=self.cloud is not None and prefer != "local",
            reason=reason,
        )

    def see(self, image_b64: str, question: str, *, system: str = "", max_tokens: int = 300) -> BrainReply:
        """Ask the LOCAL vision model about an image. Images never go to the cloud."""
        msgs: list[Message] = []
        if system:
            msgs.append(Message(role=Role.SYSTEM, content=system))
        msgs.append(Message(role=Role.USER, content=question, images=[image_b64]))
        started = self._clock()
        try:
            out = self.local.generate(msgs, model=self.vision_model, temperature=0.2,
                                      max_tokens=max_tokens, think=False)
        except Exception as exc:
            raise BrainUnavailable(
                f"The local vision model '{self.vision_model}' isn't available."
            ) from exc
        self.last_brain = "local"
        return BrainReply(strip_reasoning(str(out.get("content", ""))), "local", self._clock() - started)

    def warm_up(self) -> float:
        """Load the private model into memory now, so the first offline answer is quicker."""
        started = self._clock()
        try:
            self.local.generate([Message(role=Role.USER, content="hi")], model=self.local_model,
                                max_tokens=1, think=False)
        except Exception as exc:  # pragma: no cover - depends on a running Ollama
            log.info("Warm-up skipped: %s", type(exc).__name__)
        return self._clock() - started


def system(text: str) -> Message:
    return Message(role=Role.SYSTEM, content=text)


def user(text: str) -> Message:
    return Message(role=Role.USER, content=text)


def assistant(text: str) -> Message:
    return Message(role=Role.ASSISTANT, content=text)
