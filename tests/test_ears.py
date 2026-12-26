import numpy as np

from ultron.ears import LocalEars, float32_to_wav, split_wake, wav_to_float32


def test_wake_word_variants():
    for t in ["Ultron, open Spotify", "Hey Ultron open Spotify", "Altron. Open Spotify", "ultra on open spotify", "OK Ultron, open Spotify"]:
        h = split_wake(t)
        assert h.woke and h.command.lower().startswith("open spotify"), t


def test_wake_word_must_come_first():
    for t in ["I told Ultron hi", "ultraviolet light", "the ultra marathon", "Open Spotify"]:
        assert not split_wake(t).woke, t


def test_wake_only():
    h = split_wake("Hey Ultron.")
    assert h.woke and h.command == ""


def test_wav_roundtrip():
    a = (np.sin(np.linspace(0, 100, 16000)) * 0.5).astype(np.float32)
    b = wav_to_float32(float32_to_wav(a))
    assert b.shape == a.shape and np.abs(a - b).max() < 1e-3


def test_hear_rechecks_the_first_second(monkeypatch):
    ears = LocalEars()
    calls = []

    def fake(audio):
        calls.append(len(audio))
        return "Ultron" if len(calls) == 2 else "open notes"

    monkeypatch.setattr(ears, "transcribe", fake)
    h = ears.hear(float32_to_wav(np.zeros(32000, dtype=np.float32)))
    assert h.woke and h.command == "open notes" and calls[1] < calls[0]
