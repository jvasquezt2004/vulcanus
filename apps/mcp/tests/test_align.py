import base64
import json
import math
from pathlib import Path

import numpy as np
import pytest

from vulcanus.models.align.main import Align, WordTiming

# Fixtures copied from the Desert Ant Labs SDK test suite. `golden.json` holds a synthetic signal's
# log-mel from the training-side Python frontend and the corrections the cascade produced on it;
# `calibration_golden.json` holds calibrator inputs with their expected outputs.
FIXTURES = Path(__file__).parent / "fixtures" / "align"
GOLDEN = json.loads((FIXTURES / "golden.json").read_text())
CALIBRATION = json.loads((FIXTURES / "calibration_golden.json").read_text())


def synthetic_audio(n: int, rate: int) -> np.ndarray:
    t = np.arange(n) / rate
    return (0.3 * np.sin(2 * np.pi * 200 * t) + 0.2 * np.sin(2 * np.pi * 350 * t) + 0.1 * np.sin(2 * np.pi * 61 * t) * np.sin(2 * np.pi * 3 * t)).astype(np.float32)


@pytest.fixture(scope="module")
def align():
    return Align.load()


def test_calibrator_matches_the_reference(align):
    for features, expected in zip(CALIBRATION["features"], CALIBRATION["corrections"]):
        assert align.calibrator.correction(features) == pytest.approx(expected, abs=1e-6)


def test_log_mel_matches_the_reference(align):
    got = align.frontend.log_mel(synthetic_audio(GOLDEN["n_samples"], GOLDEN["sample_rate"]))
    reference = np.frombuffer(base64.b64decode(GOLDEN["logmel_b64"]), "<f4")
    assert got.shape[1] == GOLDEN["n_frames"] and got.size == reference.size
    error = float(np.mean((got.ravel() - reference) ** 2))
    psnr = 10 * math.log10(float(np.abs(reference).max()) ** 2 / max(error, 1e-12))
    assert psnr > 60


def test_cascade_matches_the_recorded_corrections(align):
    words = [WordTiming(**w) for w in GOLDEN["words"]]
    audio = synthetic_audio(GOLDEN["n_samples"], GOLDEN["sample_rate"])
    refined = align.refine(words, audio, language=GOLDEN["language"], sample_rate=GOLDEN["sample_rate"])
    assert len(refined) == len(words)
    checked, worst = 0, 0.0
    for i, (before, after) in enumerate(zip(words, refined)):
        if not after.refined:  # the synthetic audio can put a start after its end; those are left alone
            continue
        checked += 2
        worst = max(worst, abs((after.start - before.start) - GOLDEN["corrections"][2 * i]), abs((after.end - before.end) - GOLDEN["corrections"][2 * i + 1]))
    assert checked > 0
    assert worst * 1000 < 15  # ms; the reference documents 15 ms of drift allowed between runtimes


def test_unsupported_language_is_returned_unchanged(align):
    words = [WordTiming(text="hello", start=0.5, end=0.9)]
    assert not align.is_supported("xx")
    assert align.refine(words, synthetic_audio(16000, 16000), language="xx", sample_rate=16000) == words


@pytest.mark.parametrize("bad", [math.nan, math.inf, 1e17, -5.0])
def test_bad_times_are_rejected_with_the_word_named(align, bad):
    with pytest.raises(ValueError, match="word 1 end"):
        align.refine([WordTiming(text="a", start=0, end=1), WordTiming(text="b", start=1, end=bad)], synthetic_audio(16000, 16000), language="en", sample_rate=16000)


def test_empty_audio_is_rejected(align):
    with pytest.raises(ValueError, match="empty"):
        align.refine([WordTiming(text="a", start=0, end=1)], np.zeros(0, np.float32), language="en", sample_rate=16000)
