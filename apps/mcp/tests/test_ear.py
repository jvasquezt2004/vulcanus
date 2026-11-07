import json
from pathlib import Path

import numpy as np
import pytest

from vulcanus.models.ear.frontend import log_mel, window_offsets
from vulcanus.models.ear.main import Ear
from vulcanus.models.ear.results import Candidate, Detection

# Golden values copied from the Desert Ant Labs SDK test suite: the Python frontend the
# detector was exported with, evaluated on a signal given by a formula.
GOLDEN = json.loads((Path(__file__).parent / "fixtures" / "ear" / "ear_frontend_golden.json").read_text())
SR = 16_000


@pytest.fixture(scope="module")
def ear():
    return Ear.load()


def test_frontend_matches_the_reference(ear):
    t = np.arange(3000 * 160) / SR
    signal = (0.5 * np.sin(2 * np.pi * 440 * t) + 0.25 * np.sin(2 * np.pi * 1234.5 * t) + 0.05 * np.sin(2 * np.pi * 97 * t)).astype(np.float32)
    features = log_mel(signal, ear.filters, ear.meta["frontend"])
    assert features.shape == (GOLDEN["mels"], GOLDEN["frames"])
    for spot in GOLDEN["spots"]:
        assert features[spot["mel"], spot["frame"]] == pytest.approx(spot["value"], abs=2e-3), spot
    np.testing.assert_allclose(features.mean(axis=1), GOLDEN["rowMeans"], atol=2e-3)
    assert features.min() == pytest.approx(GOLDEN["min"], abs=2e-3)
    assert features.max() == pytest.approx(GOLDEN["max"], abs=2e-3)


def test_short_audio_is_padded_with_silence(ear):
    assert log_mel(np.zeros(1000, np.float32), ear.filters, ear.meta["frontend"]).shape == (80, 3000)


def speechlike(seconds: float, rate_hz: float = 4.0) -> np.ndarray:
    """Noise whose loudness rises and falls at syllable rate."""
    t = np.arange(int(seconds * SR)) / SR
    envelope = 0.5 + 0.5 * np.sin(2 * np.pi * rate_hz * t)
    return (np.random.default_rng(0).standard_normal(len(t)) * 0.2 * envelope).astype(np.float32)


def test_windows_prefer_speech_over_a_steady_tone_and_silence():
    tone = (0.5 * np.sin(2 * np.pi * 440 * np.arange(40 * SR) / SR)).astype(np.float32)
    audio = np.concatenate([tone, speechlike(40), np.zeros(40 * SR, np.float32)])
    # candidates start every 10 s; the window at 10 s is all tone, those at 80 s and 90 s are silence
    chosen = window_offsets(audio, count=7, window=30 * SR, hop=160)
    assert len(chosen) == 7
    assert not {10 * SR, 80 * SR, 90 * SR} & set(chosen)


def test_short_recordings_use_one_window():
    assert window_offsets(speechlike(10), count=3, window=30 * SR, hop=160) == [0]


def test_reliability_rules():
    def det(*pairs):
        return Detection(candidates=[Candidate(language=l, probability=p) for l, p in pairs], windows=3)

    assert det(("pt", 0.91), ("es", 0.05)).reliable
    assert not det(("pt", 0.5), ("es", 0.4)).reliable          # too close
    assert not det(("sv", 0.95), ("da", 0.01)).reliable        # confidently confusable
    assert det(("pt", 0.91), ("es", 0.05)).language == "pt"


def test_identifies_the_language_of_speech(ear):
    detection = ear.identify(speechlike(35), sample_rate=SR)
    assert detection.language and 0 < detection.confidence <= 1
    probabilities = [c.probability for c in detection.candidates]
    assert probabilities == sorted(probabilities, reverse=True)
