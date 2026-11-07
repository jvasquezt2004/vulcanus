import json
from pathlib import Path

import numpy as np
import pytest

from vulcanus.models.who import voices
from vulcanus.models.who.decision import Decision, FrameClock, Stretch
from vulcanus.models.who.main import Who
from vulcanus.models.who.results import Diarization
from vulcanus.models.who.voices import LabelledTurn, Piece

# Fixtures and expected values come from the Desert Ant Labs SDK test suite.
FIXTURES = Path(__file__).parent / "fixtures" / "who"
SR = 16_000


def tones(seconds=30):
    t = np.arange(int(seconds * SR)) / SR
    return (0.5 * np.sin(2 * np.pi * 440 * t) + 0.25 * np.sin(2 * np.pi * 1234.5 * t) + 0.05 * np.sin(2 * np.pi * 97 * t)).astype(np.float32)


def turns_signal(seconds=100):
    """Two harmonic voices taking three-second turns with half a second between, period 7 s, under a 4 Hz envelope."""
    t = np.arange(int(seconds * SR)) / SR
    phase = t % 7.0
    envelope = 0.5 + 0.5 * np.sin(2 * np.pi * 4.0 * t)
    x = np.zeros_like(t)
    for (f0, amps), (lo, hi) in zip([(120.0, [0.5, 0.25, 0.125, 0.06]), (210.0, [0.5, 0.25, 0.125, 0.06])], [(0.0, 3.0), (3.5, 6.5)]):
        tone = sum(a * np.sin(2 * np.pi * f0 * (k + 1) * t) for k, a in enumerate(amps))
        x += np.where((phase >= lo) & (phase < hi), envelope * tone, 0.0)
    return x.astype(np.float32)


# --- pure logic ----------------------------------------------------------------------------------------------


def test_a_query_below_the_presence_threshold_never_speaks():
    trained = Decision(0.5, 0.5, "product", 1)
    masks = np.array([[0.9, 0.9, 0.9], [0.1, 0.9, 0.9]])
    assert trained.stretches(np.array([0.4, 0.9]), masks) == [Stretch(1, 1, 3)]


def test_the_product_rule_scales_the_mask_by_presence():
    masks = np.array([[0.9, 0.8, 0.85, 0.2]])  # presence 0.6: the product passes 0.5 only where the mask is above 0.8333
    assert Decision(0.5, 0.5, "product", 1).stretches(np.array([0.6]), masks) == [Stretch(0, 0, 1), Stretch(0, 2, 3)]
    assert Decision(0.5, 0.5, "mask", 1).stretches(np.array([0.6]), masks) == [Stretch(0, 0, 3)]


def test_pooling_decides_whole_groups_of_frames():
    masks = np.array([[0.9, 0.9, 0.9, 0.2, 0.2, 0.2, 0.2, 0.2]])
    assert Decision(0.5, 0.5, "product", 4).stretches(np.array([0.9]), masks) == [Stretch(0, 0, 4)]
    assert Decision(0.5, 0.5, "product", 1).stretches(np.array([0.9]), masks) == [Stretch(0, 0, 3)]


def test_a_stretch_that_runs_to_the_end_is_closed():
    assert Decision(0.5, 0.5).stretches(np.array([0.9]), np.array([[0.1, 0.9, 0.9]])) == [Stretch(0, 1, 3)]


def test_frames_are_centred_and_spaced_by_the_clock():
    clock = FrameClock(step=0.08, first_centre=0.0125)
    start, end = clock.bounds(Stretch(0, 0, 3))
    assert start == 0 and end == pytest.approx(0.0125 + 0.16 + 0.04)
    assert clock.bounds(Stretch(0, 10, 11))[0] == pytest.approx(0.0125 + 0.8 - 0.04)


def test_speakers_are_numbered_in_order_of_first_appearance():
    labelled = [LabelledTurn(0.8, 1.6, 7), LabelledTurn(0.0, 0.4, 2), LabelledTurn(2.4, 2.48, 7), LabelledTurn(2.0, 2.24, 2)]
    result = Diarization.from_labelled(labelled, 3.0)
    assert result.speaker_count == 2 and [t.speaker for t in result.turns] == [0, 1, 0, 1]
    assert [t.start for t in result.turns] == sorted(t.start for t in result.turns)
    assert len(result.turns_of(1)) == 2


def test_dropping_quiet_speakers_renumbers_the_rest():
    result = Diarization.from_labelled([LabelledTurn(0, 1, 0), LabelledTurn(1, 10, 1), LabelledTurn(10, 20, 2)], 20.0)
    kept = result.keeping_speakers(0.2)  # speaker 0 spoke 1 s of 20
    assert kept.speaker_count == 2 and [t.speaker for t in kept.turns] == [0, 1]
    assert result.keeping_speakers(0.0) is result


def test_pieces():
    assert voices.cut(4000, 30000) == [Piece(0, 4000)] and voices.cut(30000, 30000) == [Piece(0, 30000)]
    pieces = voices.cut(70000, 30000)
    assert pieces == [Piece(0, 30000), Piece(30000, 60000), Piece(60000, 70000)] and sum(p.frames for p in pieces) == 70000


def test_voice_windows():
    assert voices.windows(800, 3256, 128, 8) == [voices.VoiceWindow(0, 0, 100, 0)]  # short: one padded window
    windows = voices.windows(9000, 3256, 128, 8)
    assert windows[0].start == 0 and windows[-1].start + 3256 == 9000  # the last window ends at the recording's end
    placed = 0
    for w in windows:
        assert w.place_low == placed  # kept columns land where the previous window stopped
        placed += w.keep_high - w.keep_low
    assert placed == 9000 // 8
    for a, b in zip(windows, windows[1:]):
        assert b.start in (a.start + 3256 - 256, 9000 - 3256)


def test_a_column_is_the_lanes_when_half_its_frames_are():
    solo = np.zeros(24, np.float32)
    solo[0:4] = 1  # half of column 0
    solo[8:11] = 1  # under half of column 1
    solo[16:24] = 1  # all of column 2
    assert voices.column_mask(solo, 0, 4, 8).tolist() == [True, False, True, False]
    assert voices.column_mask(solo, 8, 4, 8).tolist() == [False, True, False, True]


def test_a_lane_without_a_voice_folds_into_the_nearest_voiced_lane_in_time():
    def turns(*spans):
        return [LabelledTurn(a, b, 0) for a, b in spans]

    voiced = [turns((0, 10), (20, 30)), turns((12, 18))]
    lanes = [0, 1]
    assert voices.nearest(turns((10.5, 11)), voiced, lanes) == 0  # 0.5 s from lane 0, 1 s from lane 1
    assert voices.nearest(turns((16, 21)), voiced, lanes) == 1  # 2 s inside lane 1 against 1 s inside lane 0
    assert voices.nearest(turns((17, 21)), voiced, lanes) == 0  # 1 s with each: the first wins the tie
    assert voices.nearest(turns((17.5, 21)), voiced, lanes) == 0
    assert voices.nearest(turns((14, 20.5)), voiced, lanes) == 1
    assert voices.nearest(turns((40, 41)), voiced, lanes) == 0
    assert voices.first_appearance([3, 3, 0, 5, 0]) == [0, 0, 1, 2, 1]


def test_average_linkage_joins_the_near_and_keeps_the_far_apart():
    a, b = np.array([1, 0, 0], np.float32), np.array([0, 1, 0], np.float32)
    near_a = voices.unit(np.array([0.96, 0.28, 0], np.float32))
    assert voices.average_linkage([a, b, near_a, b], 0.55) == [0, 1, 0, 1]
    assert voices.average_linkage([a], 0.55) == [0] and voices.average_linkage([], 0.55) == []


def test_average_linkage_matches_its_definition_on_random_vectors():
    def reference(unit, cosine):
        members = [[i] for i in range(len(unit))]
        while len(members) > 1:
            best, pair = np.inf, (0, 0)
            for a in range(len(members)):
                for b in range(a + 1, len(members)):
                    mean = np.mean([1 - float(unit[i] @ unit[j]) for i in members[a] for j in members[b]])
                    if mean < best:
                        best, pair = mean, (a, b)
            if best >= 1 - cosine:
                break
            members[pair[0]] += members[pair[1]]
            del members[pair[1]]
        labels = [0] * len(unit)
        for k, group in enumerate(sorted(members, key=min)):
            for i in group:
                labels[i] = k
        return labels

    rng = np.random.default_rng(7)
    centres = [voices.unit(rng.uniform(-1, 1, 16).astype(np.float32)) for _ in range(6)]
    vectors = [voices.unit((centres[i % 6] + rng.uniform(-0.25, 0.25, 16)).astype(np.float32)) for i in range(60)]
    for cosine in (0.4, 0.55, 0.7, 0.9):
        assert voices.average_linkage(vectors, cosine) == reference(vectors, cosine), cosine


def test_touching_turns_of_one_speaker_become_one():
    turns = [LabelledTurn(0, 1, 3), LabelledTurn(1, 2.5, 3), LabelledTurn(4, 5, 3), LabelledTurn(1, 2, 1)]
    assert voices.join_touching(turns) == [LabelledTurn(1, 2, 1), LabelledTurn(0, 2.5, 3), LabelledTurn(4, 5, 3)]


# --- with the real model -------------------------------------------------------------------------------------


@pytest.fixture(scope="module")
def who():
    return Who.load()


def test_the_frontend_matches_the_reference(who):
    golden = json.loads((FIXTURES / "who_frontend_golden.json").read_text())
    signal = tones(golden["signal"]["seconds"])
    means = who.frontend.means(signal)
    frames = who.frontend.frames(len(signal))
    assert frames == golden["frames"]
    values = who.frontend.features(signal, 0, frames, means)
    np.testing.assert_allclose(values.mean(axis=0), golden["rowMeans"], atol=2e-4)
    for spot in golden["spots"]:
        assert values[spot["frame"], spot["mel"]] == pytest.approx(spot["value"], abs=1e-3), spot
    assert values.min() == pytest.approx(golden["min"], abs=1e-3) and values.max() == pytest.approx(golden["max"], abs=1e-3)


def test_the_pipeline_matches_the_reference_on_the_formula_signal(who):
    golden = json.loads((FIXTURES / "who_parity_golden.json").read_text())
    [piece] = golden["pieces"]
    presence, _, queries, frames = who.logits(turns_signal(), sample_rate=SR)
    assert frames == piece["frames"] and len(presence) == piece["queries"]
    assert np.abs(queries.mean(axis=1) - piece["query_row_means"]).max() < 0.01
    assert set(np.flatnonzero(presence > 0)) == {i for i, v in enumerate(piece["presence_logits"]) if v > 0}


def test_a_signal_without_speech_has_no_speakers(who):
    # the reference finds none in this synthetic signal either (its golden has no segments)
    result = who.diarize(turns_signal(30), sample_rate=SR)
    assert result.turns == [] and result.speaker_count == 0
