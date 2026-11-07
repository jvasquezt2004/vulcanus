from __future__ import annotations

import unicodedata
from dataclasses import dataclass


@dataclass
class Span:
    """A labelled stretch of text, as [start, end) offsets in characters."""

    start: int
    end: int
    label: str
    score: float = 1.0


def is_word_char(text: str, i: int) -> bool:
    """A letter, number or combining mark: what a word is made of."""
    if not 0 <= i < len(text):
        return False
    c = text[i]
    return c.isalpha() or c.isnumeric() or unicodedata.category(c)[0] == "M"


def is_space(text: str, i: int) -> bool:
    return 0 <= i < len(text) and text[i].isspace()


def merge_same_label(spans: list[Span]) -> list[Span]:
    """Join spans of one label that touch or overlap; drop spans swallowed by another label's span."""
    out: list[Span] = []
    for s in sorted(spans, key=lambda s: (s.start, -(s.end - s.start), s.label)):
        if out and s.label == out[-1].label and s.start <= out[-1].end:
            out[-1].end = max(out[-1].end, s.end)
        elif not out or s.start >= out[-1].end:
            out.append(Span(s.start, s.end, s.label, s.score))
    return out


def by_position(spans: list[Span]) -> list[Span]:
    return sorted(spans, key=lambda s: (s.start, s.end))
