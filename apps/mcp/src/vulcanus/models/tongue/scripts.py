from __future__ import annotations

from bisect import bisect_right
from collections import Counter
from typing import Literal, Mapping, Sequence

from pydantic import BaseModel

# (first code point, last code point, script), sorted and non-overlapping
SCRIPT_RANGES = (
    (0x0041, 0x005A, "Latin"),
    (0x0061, 0x007A, "Latin"),
    (0x00C0, 0x024F, "Latin"),
    (0x0370, 0x03FF, "Greek"),
    (0x0400, 0x052F, "Cyrillic"),
    (0x0530, 0x058F, "Armenian"),
    (0x0590, 0x05FF, "Hebrew"),
    (0x0600, 0x06FF, "Arabic"),
    (0x0700, 0x074F, "Syriac"),
    (0x0750, 0x077F, "Arabic"),
    (0x0780, 0x07BF, "Thaana"),
    (0x08A0, 0x08FF, "Arabic"),
    (0x0900, 0x097F, "Devanagari"),
    (0x0980, 0x09FF, "Bengali"),
    (0x0A00, 0x0A7F, "Gurmukhi"),
    (0x0A80, 0x0AFF, "Gujarati"),
    (0x0B00, 0x0B7F, "Oriya"),
    (0x0B80, 0x0BFF, "Tamil"),
    (0x0C00, 0x0C7F, "Telugu"),
    (0x0C80, 0x0CFF, "Kannada"),
    (0x0D00, 0x0D7F, "Malayalam"),
    (0x0D80, 0x0DFF, "Sinhala"),
    (0x0E00, 0x0E7F, "Thai"),
    (0x0E80, 0x0EFF, "Lao"),
    (0x0F00, 0x0FFF, "Tibetan"),
    (0x1000, 0x109F, "Myanmar"),
    (0x10A0, 0x10FF, "Georgian"),
    (0x1100, 0x11FF, "Hangul"),
    (0x1200, 0x137F, "Ethiopic"),
    (0x13A0, 0x13FF, "Cherokee"),
    (0x1780, 0x17FF, "Khmer"),
    (0x1800, 0x18AF, "Mongolian"),
    (0x1F00, 0x1FFF, "Greek"),
    (0x2D00, 0x2D2F, "Georgian"),
    (0x2DE0, 0x2DFF, "Cyrillic"),
    (0x3040, 0x309F, "Hiragana"),
    (0x30A0, 0x30FF, "Katakana"),
    (0x3130, 0x318F, "Hangul"),
    (0x31F0, 0x31FF, "Katakana"),
    (0x3400, 0x4DBF, "Han"),
    (0x4E00, 0x9FFF, "Han"),
    (0xA640, 0xA69F, "Cyrillic"),
    (0xAB70, 0xABBF, "Cherokee"),
    (0xAC00, 0xD7AF, "Hangul"),
    (0xF900, 0xFAFF, "Han"),
    (0xFB50, 0xFDFF, "Arabic"),
    (0xFE70, 0xFEFF, "Arabic"),
)
_STARTS = [start for start, _, _ in SCRIPT_RANGES]


class Route(BaseModel):
    """What the script alone says about the language.

    decisive: one language uses this script, no model needed.
    narrowing: a few languages share it; the model chooses among them.
    ambiguous: no script carries enough evidence.
    """

    verdict: Literal["decisive", "narrowing", "ambiguous"]
    candidates: list[str]
    script: str | None


def script_of(char: str) -> str | None:
    code = ord(char)
    i = bisect_right(_STARTS, code) - 1
    if i >= 0 and code <= SCRIPT_RANGES[i][1]:
        return SCRIPT_RANGES[i][2]
    return None


def _presence(histogram: Counter[str], among: Sequence[str]) -> str | None:
    """The best script of `among` that has enough evidence in the text.

    A script only some languages use wins even when Latin letters outnumber it (Latin brand
    names sit inside Greek or Thai text all the time), as long as it holds at least half of
    the scripted characters, or at least two characters and a quarter of them. Ties go to
    the greatest script name.
    """
    scripted = sum(histogram.values())
    candidates = [(histogram[name], name) for name in among if histogram[name] > 0]
    if not candidates:
        return None
    count, name = max(candidates)
    share = count / scripted
    return name if share >= 0.5 or (count >= 2 and share >= 0.25) else None


def route(text: str, decisive: Mapping[str, str], narrowing: Mapping[str, list[str]]) -> Route:
    """Route already-normalized text. `decisive` and `narrowing` come from the model metadata."""
    histogram = Counter(s for c in text if (s := script_of(c)))
    if not histogram:
        return Route(verdict="ambiguous", candidates=[], script=None)
    # Japanese mixes Han with kana, so any kana settles it even when Han outnumbers them
    if histogram["Hiragana"] or histogram["Katakana"]:
        return Route(verdict="decisive", candidates=["ja"], script="Japanese")
    if script := _presence(histogram, list(decisive)):
        return Route(verdict="decisive", candidates=[decisive[script]], script=script)
    if script := _presence(histogram, list(narrowing)):
        return Route(verdict="narrowing", candidates=narrowing[script], script=script)
    dominant = max((count, name) for name, count in histogram.items())[1]
    return Route(verdict="ambiguous", candidates=[], script=dominant)
