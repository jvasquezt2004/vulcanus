from __future__ import annotations

import re
from typing import Sequence

from pydantic import BaseModel

LOOKBACK = 8  # a clip may start this many sentences before its anchor
LOOKAHEAD = 14  # ...and end this many after
MIN_SENTENCES = 3
MAX_SENTENCES = 10
JACCARD_MAX = 0.5  # drop a clip sharing more than this fraction of its words with a kept one
WORDS_PER_SECOND = 2.5  # the transcript has no timestamps, so duration is estimated from word count
_EPS = 1e-6

Span = tuple[int, int, float]  # first sentence, last sentence, score


class Clip(BaseModel):
    id: int
    sentence_ids: list[int]
    text: str
    score: float
    percentile: float  # 1.0 for the best clip, 0.0 for the last
    estimated_duration_sec: float


def budget(transcript: Sequence[str], limit: int | None = None) -> int:
    """The most clips to return: the caller's `limit`, else a ceiling set by the video's duration.

    8 under 5 minutes, 11 under 10, 13 under 30, 14 beyond. A ceiling and never a quota: a
    transcript with fewer good moments returns fewer. The limit also sizes the candidate pool
    (see `enumerate_candidates`), so it changes which clips are found, not only how many.
    """
    if limit is not None:
        return max(1, limit)
    words = sum(max(1, len(sentence.split())) for sentence in transcript)
    minutes = words / WORDS_PER_SECOND / 60
    return 8 if minutes < 5 else 11 if minutes < 10 else 13 if minutes < 30 else 14


def enumerate_candidates(n: int, saliency: Sequence[float], budget: int) -> list[list[int]]:
    """Every span worth scoring: around each of the `4 * budget` most salient sentences, all runs of
    3 to 10 sentences that contain it, starting up to 8 sentences before it and ending up to 14 after."""
    anchors = sorted(range(len(saliency)), key=lambda i: -saliency[i])[: max(budget * 4, 12)]
    seen: set[tuple[int, int]] = set()
    for anchor in anchors:
        if anchor >= n:
            continue
        for low in range(max(0, anchor - LOOKBACK), anchor + 1):
            for high in range(anchor, min(n, anchor + LOOKAHEAD + 1)):
                if MIN_SENTENCES <= high - low + 1 <= MAX_SENTENCES:
                    seen.add((low, high))
    return [list(range(low, high + 1)) for low, high in sorted(seen)]


def select_non_overlapping(spans: Sequence[Span], budget: int) -> list[Span]:
    """The highest-scoring set of at most `budget` spans that do not overlap (weighted interval
    scheduling). A greedy pass would let the best span take a sentence a second-best one needs.

    Near-ties are broken deterministically, not on float noise: spans are ordered by (end, start),
    a score must beat the incumbent by 1e-6 to displace it, and among totals within 1e-6 of the
    best the smallest number of clips wins (an extra clip that earned nothing is not emitted).
    """
    ordered = sorted(spans, key=lambda s: (s[1], s[0]))
    if not ordered or budget <= 0:
        return []
    n = len(ordered)
    prev = [-1] * n  # last span ending before span i starts
    for i in range(n):
        j = i - 1
        while j >= 0 and ordered[j][1] >= ordered[i][0]:
            j -= 1
        prev[i] = j
    neg = -1.7976931348623157e308
    dp = [[neg] * (budget + 1) for _ in range(n + 1)]
    take = [[False] * (budget + 1) for _ in range(n + 1)]
    dp[0] = [0.0] * (budget + 1)
    for i in range(1, n + 1):
        p = prev[i - 1] + 1
        for k in range(budget + 1):
            skip = dp[i - 1][k]
            use = dp[p][k - 1] + ordered[i - 1][2] if k >= 1 and dp[p][k - 1] > neg / 2 else neg
            if use > skip + _EPS:
                dp[i][k], take[i][k] = use, True
            else:
                dp[i][k] = skip
    totals = dp[n]
    best = max(totals)  # the maximum first: summing several sub-epsilon steps could pass epsilon
    k = next(k for k in range(budget + 1) if totals[k] >= best - _EPS)
    chosen: list[Span] = []
    i = n
    while i > 0 and k > 0:
        if take[i][k]:
            chosen.append(ordered[i - 1])
            k -= 1
            i = prev[i - 1] + 1
        else:
            i -= 1
    return chosen[::-1]


def dedupe(spans: Sequence[Span], transcript: Sequence[str]) -> list[Span]:
    """Drop a span whose words overlap an already kept span's by more than half."""
    def words(span: Span) -> set[str]:
        return {w for i in range(span[0], span[1] + 1) for w in transcript[i].split()}

    kept: list[Span] = []
    for span in spans:
        mine = words(span)
        if not any(len(mine & other) / max(len(mine | other), 1) > JACCARD_MAX for other in map(words, kept)):
            kept.append(span)
    return kept


def rank(candidates: Sequence[Sequence[int]], scores: Sequence[float], transcript: Sequence[str], limit: int | None) -> list[Clip]:
    """Scored candidates in, ranked non-overlapping clips out (best first)."""
    spans = [(c[0], c[-1], scores[i]) for i, c in enumerate(candidates)]
    chosen = dedupe(select_non_overlapping(spans, budget(transcript, limit)), transcript)
    ranked = sorted(chosen, key=lambda s: -s[2])
    clips = []
    for i, (first, last, score) in enumerate(ranked):
        ids = list(range(first, last + 1))
        words = sum(len(transcript[j].split()) for j in ids)
        clips.append(
            Clip(
                id=i,
                sentence_ids=ids,
                text=" ".join(transcript[j] for j in ids),
                score=score,
                percentile=1.0 - i / (len(ranked) - 1) if len(ranked) > 1 else 1.0,
                estimated_duration_sec=words / WORDS_PER_SECOND,
            )
        )
    return clips


# Cues that a sentence opens a moment worth watching ("hook") or lands one ("payoff").
_HOOKS = [
    r"\bhere'?s\b", r"nobody", r"most people", r"the (mistake|secret|truth|problem|reason)", r"\bwhat if\b", r"\bwhy\b",
    r"\bhow (to|i|we|you)\b", r"\?", r"\b(never|always|everyone|no one|nobody)\b", r"\b(biggest|worst|best|craziest|first|only|most)\b",
]  # fmt: skip
_PAYOFFS = [r"\bso\b", r"that'?s why", r"the point", r"which means", r"turns out", r"the result"]
_HOOK_PATTERNS = [re.compile(p, re.IGNORECASE) for p in _HOOKS]
_PAYOFF_PATTERNS = [re.compile(p, re.IGNORECASE) for p in _PAYOFFS]


def discourse_features(sentence: str, position: float) -> list[float]:
    """The 5 scalars the selector was trained with, in this order: position in the transcript
    (0..1), how many hook cues match, how many payoff cues match (counts, not flags), whether it
    ends with a question mark, and digits as a share of its length."""
    t = sentence.lower()
    digits = sum(c.isnumeric() for c in t)
    return [
        position,
        float(sum(bool(p.search(t)) for p in _HOOK_PATTERNS)),
        float(sum(bool(p.search(t)) for p in _PAYOFF_PATTERNS)),
        1.0 if t.strip().endswith("?") else 0.0,
        digits / (len(t) + 1),
    ]
