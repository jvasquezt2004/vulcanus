import struct

import pytest

from vulcanus.models.clips import pipeline
from vulcanus.models.clips.main import Clips
from vulcanus.models.clips.tokenizer import Tokenizer

# Cases ported from the Desert Ant Labs SDK test suite.


def transcript_of(minutes: float) -> list[str]:
    return ["one two three four five"] * (int(minutes * 60 * 2.5) // 5)


def test_budget_is_a_duration_ceiling():
    assert [pipeline.budget(transcript_of(m)) for m in (1, 4.9, 7, 20, 45, 300)] == [8, 8, 11, 13, 14, 14]
    assert pipeline.budget([]) == 8


def test_a_limit_sizes_the_selection_and_keeps_the_best():
    transcript = [f"sentence number {i} with distinct words {i}" for i in range(12)]
    candidates = [list(range(0, 3)), list(range(4, 7)), list(range(8, 11))]
    scores = [0.2, 0.9, 0.5]
    assert len(pipeline.rank(candidates, scores, transcript, None)) == 3
    assert [c.score for c in pipeline.rank(candidates, scores, transcript, 2)] == [0.9, 0.5]
    assert pipeline.budget(transcript, 0) == 1  # a zero limit is floored at 1


def test_selection_prefers_the_best_compatible_set():
    chosen = pipeline.select_non_overlapping([(0, 9, 10.0), (0, 3, 6.0), (5, 9, 6.0)], budget=4)
    assert [(a, b) for a, b, _ in chosen] == [(0, 3), (5, 9)]  # two good spans beat one better one


def test_selection_never_overlaps_and_respects_the_budget():
    chosen = sorted(pipeline.select_non_overlapping([(0, 4, 5), (3, 7, 9), (6, 10, 4), (8, 12, 7)], budget=3))
    assert all(a[1] < b[0] for a, b in zip(chosen, chosen[1:]))
    spans = [(i * 2, i * 2 + 1, float(i)) for i in range(20)]
    assert len(pipeline.select_non_overlapping(spans, 3)) == 3
    assert pipeline.select_non_overlapping(spans, 0) == []


def test_an_extra_clip_that_earns_nothing_is_not_emitted():
    # totals within 1e-6 of the best: the smaller set wins
    assert len(pipeline.select_non_overlapping([(0, 1, 1.0), (3, 4, 0.0000001)], budget=2)) == 1


def test_dedupe():
    transcript = ["alpha beta gamma", "delta epsilon zeta", "eta theta iota"]
    kept = pipeline.dedupe([(0, 1, 9.0), (0, 1, 8.0), (2, 2, 7.0)], transcript)
    assert [s[2] for s in kept] == [9.0, 7.0]  # the first of a duplicate pair is kept
    distinct = ["alpha beta", "gamma delta", "epsilon zeta", "eta theta"]
    assert len(pipeline.dedupe([(0, 1, 9.0), (2, 3, 8.0)], distinct)) == 2


def test_candidates_respect_the_span_bounds():
    candidates = pipeline.enumerate_candidates(40, [float(40 - i) for i in range(40)], budget=10)
    assert candidates
    for span in candidates:
        assert pipeline.MIN_SENTENCES <= len(span) <= pipeline.MAX_SENTENCES
        assert span == list(range(span[0], span[-1] + 1)) and 0 <= span[0] and span[-1] < 40
    assert len({tuple(c) for c in candidates}) == len(candidates)
    assert pipeline.enumerate_candidates(2, [1, 0], budget=8) == []


def test_discourse_features():
    assert pipeline.discourse_features("the cat sat on the mat", 0.25) == [0.25, 0, 0, 0, 0]
    assert pipeline.discourse_features("Here's why nobody ever wins", 0)[1] == 4  # counts, not flags
    assert pipeline.discourse_features("what if it is true?  ", 0)[3] == 1  # trailing space doesn't hide the "?"
    assert pipeline.discourse_features("1234", 0)[4] == pytest.approx(4 / 5)


def test_ranking_is_best_first_with_percentiles():
    transcript = [f"sentence number {i} with distinct words {i}" for i in range(12)]
    candidates = [[0, 1, 2], [4, 5, 6], [8, 9, 10]]
    clips = pipeline.rank(candidates, [0.2, 0.9, 0.5], transcript, None)
    assert [c.score for c in clips] == [0.9, 0.5, 0.2]
    assert [c.id for c in clips] == [0, 1, 2]
    assert (clips[0].percentile, clips[-1].percentile) == (1.0, 0.0)
    assert clips[0].sentence_ids == [4, 5, 6] and clips[0].text == " ".join(transcript[i] for i in (4, 5, 6))
    one = pipeline.rank([[0, 1, 2]], [0.4], transcript, None)
    assert one[0].percentile == 1.0  # a single clip must not divide by zero


def vocab_bytes(pieces, scores, unk=3, bos=0, eos=2):
    body = b"".join(p.encode() for p in pieces)
    return (
        b"RDTK" + b"\x01" + struct.pack("<iiii", unk, bos, eos, len(pieces))
        + struct.pack(f"<{len(pieces)}f", *scores)
        + struct.pack(f"<{len(pieces)}H", *(len(p.encode()) for p in pieces))
        + body
    )  # fmt: skip


SYNTHETIC = vocab_bytes(["<s>", "<pad>", "</s>", "<unk>", "▁a", "▁b", "▁c"], [0, 0, 0, 0, -1, -1, -1])


def test_truncation_keeps_the_end_of_sequence_token():
    tokenizer = Tokenizer(SYNTHETIC)
    ids = tokenizer.encode("a b c " * 20, 8)
    assert len(ids) == 8 and ids[0] == tokenizer.bos and ids[-1] == tokenizer.eos


def test_short_input_is_not_truncated():
    assert Tokenizer(SYNTHETIC).encode("a b", 128) == [0, 4, 5, 2]  # <s> ▁a ▁b </s>


def test_a_malformed_vocab_is_rejected():
    for raw in (b"\x00\x01\x02\x03\x04", SYNTHETIC[:-4]):
        with pytest.raises(ValueError):
            Tokenizer(raw)


def test_canonically_equivalent_pieces_stay_distinct():
    # Kannada VOWEL SIGN OO, and the VOWEL SIGN O + LENGTH MARK it decomposes to: two different pieces
    precomposed, decomposed = "▁ೋ", "▁ೋ"
    tokenizer = Tokenizer(vocab_bytes(["<s>", "<pad>", "</s>", "<unk>", precomposed, decomposed], [0, 0, 0, 0, -1, -1]))
    assert tokenizer.encode("ೋ", 128) == [0, 4, 2]


@pytest.fixture(scope="module")
def clips():
    return Clips.load()


def test_end_to_end_on_a_synthetic_talk(clips):
    topics = ["pricing", "hiring", "sleep", "running", "cooking", "money"]
    transcript = []
    for i, topic in enumerate(topics * 5):
        transcript.append(f"Here's the secret about {topic} that nobody tells you.")
        transcript.append(f"Most people get {topic} wrong, and that's why it matters {i}.")
        transcript.append(f"So the result is simple: focus on {topic} first.")
    found = clips.clips(transcript, limit=4)
    assert 1 <= len(found) <= 4
    assert [c.score for c in found] == sorted((c.score for c in found), reverse=True)
    spans = sorted((c.sentence_ids[0], c.sentence_ids[-1]) for c in found)
    assert all(a[1] < b[0] for a, b in zip(spans, spans[1:]))  # never overlapping
    assert all(pipeline.MIN_SENTENCES <= len(c.sentence_ids) <= pipeline.MAX_SENTENCES for c in found)
    assert clips.clips(transcript[:2]) == []
