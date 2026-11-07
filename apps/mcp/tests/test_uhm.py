import numpy as np
import pytest

from vulcanus.models.uhm.main import SAMPLE_RATE, group_spans, normalize, windows


S = SAMPLE_RATE


def test_no_audio_has_no_windows():
    assert windows(0) == []


def test_short_audio_is_one_window():
    assert windows(10 * S) == [(0, 10 * S)]


def test_exactly_one_window_stops_there():
    assert windows(30 * S) == [(0, 30 * S)]


def test_windows_overlap_by_five_seconds():
    assert windows(56 * S) == [(0, 30 * S), (25 * S, 55 * S), (50 * S, 56 * S)]


def test_normalize_pads_and_standardizes_the_real_samples():
    rng = np.random.default_rng(0)
    window = (rng.standard_normal(1000) * 0.3 + 0.1).astype(np.float32)
    out = normalize(window, 4000)
    assert out.shape == (4000,)
    assert np.all(out[1000:] == 0)
    assert out[:1000].mean() == pytest.approx(0, abs=1e-4)
    assert out[:1000].std(ddof=1) == pytest.approx(1, abs=1e-3)


def test_one_run_becomes_one_span():
    scores = np.zeros(100, dtype=np.float32)
    scores[10:20] = 0.9
    [span] = group_spans(scores, threshold=0.5)
    assert span.start == pytest.approx(0.2)
    assert span.end == pytest.approx(0.4)
    assert span.confidence == pytest.approx(0.9)


def test_short_runs_are_dropped():
    scores = np.zeros(100, dtype=np.float32)
    scores[10:12] = 0.9  # 0.04 s
    assert group_spans(scores, threshold=0.5, min_duration=0.12) == []


def test_runs_close_together_are_merged():
    scores = np.zeros(100, dtype=np.float32)
    scores[10:20] = 0.9
    scores[23:33] = 0.8  # starts 0.06 s after the first one ends
    [span] = group_spans(scores, threshold=0.5)
    assert span.start == pytest.approx(0.2)
    assert span.end == pytest.approx(0.66)


def test_threshold_decides_what_counts():
    scores = np.zeros(100, dtype=np.float32)
    scores[10:20] = 0.6
    assert len(group_spans(scores, threshold=0.5)) == 1
    assert group_spans(scores, threshold=0.75) == []
