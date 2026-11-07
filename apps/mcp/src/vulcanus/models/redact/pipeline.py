"""What happens around the tagger: preparing text for it, and repairing the spans it returns.

A token classifier gives ragged output: names cut mid-word, a surname detached from its given
name, an address missing its house number. Each function here fixes one such problem.
"""

from __future__ import annotations

import regex

from vulcanus.models.redact.spans import Span, by_position, is_space, is_word_char, merge_same_label

NAME_FAMILIES = {"GIVEN_NAME", "SURNAME"}
# labels found by pattern; where a pattern and the model disagree, the pattern wins
_PATTERN_OWNED = {"SSN", "CREDIT_CARD", "EMAIL", "URL", "IP_ADDRESS", "BANK_ACCOUNT", "ROUTING_NUMBER"}
_CONNECT = {"-", "'", "’"}  # joins two halves of one word: O'Brien, Jean-Pierre
_PARTICLES = {
    "de", "del", "della", "dell", "di", "da", "das", "dos", "du", "van", "von", "der", "den", "ter", "la", "le", "el", "al",
    "bin", "ibn", "mac", "mc", "o", "st", "of", "y", "e",
}  # fmt: skip
_ALL_PARTICLES = {
    "van", "von", "de", "del", "della", "dell", "di", "da", "das", "dos", "du", "zu", "af", "ter", "ten", "des", "do",
    "der", "den", "la", "le", "el", "y",
}  # fmt: skip
_US_STATES = set(
    "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA "
    "RI SC SD TN TX UT VT VA WA WV WI WY".split()
)

_US_STREET = regex.compile(
    r"\b(\d{1,6}[A-Za-z]?)\s+((?:[A-Z][A-Za-z0-9.'’-]*\s+){0,4}(?:Street|Avenue|Boulevard|Road|Lane|Drive|Court|Place|Terrace|Circle|Highway|Parkway|Square|Trail|Crescent|Alley|Loop|Way|St|Ave|Blvd|Rd|Ln|Dr|Ct|Pl|Ter|Cir|Hwy|Pkwy|Sq|Trl|Aly))\b\.?(?=$|[\s,.;:)])"
)
_STATE_ZIP = regex.compile(r"(?:,\s*|\s)([A-Z]{2})\s+(\d{5}(?:-\d{4})?)\b")
# the separator is mandatory: without it "unit4" (a product) matched as a unit number
_SECONDARY = regex.compile(
    r"\b(?:Apartment|Apt|Suite|Ste|Unit|Building|Bldg|Floor|Fl|Room|Rm|Department|Dept|Trailer|Trlr|Space|Spc|Lot)(?:\.|\s|#)\s*#?\s*(?:\d{1,4}[A-Za-z]?|[A-Za-z]\d{1,4})\b",
    regex.IGNORECASE,
)
_NUMBER_AFTER = regex.compile(r"^[\s,]{0,2}(\d{1,5}[a-zA-Z]?(?:[-/]\d{1,4}[a-zA-Z]?)?)\b")
_NUMBER_BEFORE = regex.compile(r"(\d{1,5}[a-zA-Z]?)[\s,]{0,2}$")
_NEXT_TOKEN = regex.compile(r"""^(\s+)([^\s,.;:!?)\]}"]+)""")
_BAD_GAP = regex.compile("[,;:/&|()\\[\\]{}\"<>\\n\\t]")
_ACCOUNT_LEFT = regex.compile(r"(?:\ba/?c\b|acct|account|konto|compte|cuenta|rekening|conta|\biban\b)\W{0,4}#?\s*$", regex.IGNORECASE)
_TITLE = regex.compile(r"^(\S+)\s+")
_TITLES = {
    "mr", "mrs", "ms", "miss", "mx", "master", "mstr", "dr", "prof", "professor", "doctor", "dear", "sir", "madam", "madame",
    "monsieur", "mme", "mlle", "herr", "frau", "fraulein", "frl", "mevrouw", "dhr", "signor", "signora",
}  # fmt: skip

_EDGE = {".", "'", "’", "-"}
_TRAIL = set(" \t\n\r.,;:!?)]}\"»’”'")
_LEAD = set(" \t\n\r([{\"«‘“")


def _trim(s: str, chars: set[str]) -> str:
    start, end = 0, len(s)
    while start < end and s[start] in chars:
        start += 1
    while end > start and s[end - 1] in chars:
        end -= 1
    return s[start:end]


def _upper_like(c: str) -> bool:
    return c == c.upper()


# --- text prepared for the tagger ------------------------------------------------------------------------------


def is_shouting(text: str) -> bool:
    """ALL-CAPS text, which the tagger (trained on ordinary casing) reads poorly."""
    letters = 0
    for c in text:
        if c.isalpha():
            if not c.isupper():
                return False
            letters += 1
    return letters > 1


def title_case(text: str) -> str | None:
    out, word_start = [], True
    for c in text:
        if c.isalpha():
            mapped = c.upper() if word_start else c.lower()
            if len(mapped) != 1:  # "ß".upper() is "SS": it would shift every offset after it
                return None
            out.append(mapped)
            word_start = False
        else:
            out.append(c)
            word_start = True
    return "".join(out)


def model_input(text: str) -> str:
    """What the tagger reads: shouting text is title-cased first (same length, so offsets still line up)."""
    normalised = title_case(text) if is_shouting(text) else None
    return normalised if normalised is not None and len(normalised) == len(text) else text


def casing_is_informative(text: str) -> bool:
    """Whether capital letters say anything about names. Not when every word is capitalised, or all-caps."""
    words: list[str] = []
    current, saw_lower = "", False
    for c in text:
        if c.isalpha() or c in ("'", "-", "’"):
            current += c
            saw_lower = saw_lower or c.islower()
        else:
            if current and current[0].isalpha():
                words.append(current)
            current = ""
    if current and current[0].isalpha():
        words.append(current)
    if len(words) < 3:
        return True
    if not saw_lower:
        return False
    return not all(w[0].isupper() for w in words)


def mask_text(text: str, spans: list[Span]) -> str:
    """Blank out the spans (newlines stay) so the tagger can't mistake them for names."""
    chars = list(text)
    for s in spans:
        for i in range(max(0, s.start), min(len(chars), s.end)):
            if chars[i] != "\n":
                chars[i] = " "
    return "".join(chars)


# --- tags to spans ---------------------------------------------------------------------------------------------


def bioes_to_spans(tags: list[str], offsets: list[tuple[int, int]]) -> list[Span]:
    """Turn per-token BIOES tags (Begin, Inside, End, Single, Outside) into character spans."""
    out: list[Span] = []
    label: str | None = None
    start = end = 0

    def close() -> None:
        nonlocal label
        if label is not None and end > start:
            out.append(Span(start, end, label))
        label = None

    for tag, (a, b) in zip(tags, offsets):
        if b <= a:
            continue
        if tag == "O" or "-" not in tag:
            close()
            continue
        prefix, name = tag.split("-", 1)
        if prefix == "S":
            close()
            out.append(Span(a, b, name))
        elif prefix == "B":
            close()
            label, start, end = name, a, b
        elif prefix == "I":
            if label == name:
                end = b
            else:
                close()
                label, start, end = name, a, b
        elif prefix == "E":
            if label == name:
                end = b
                close()
            else:
                close()
                out.append(Span(a, b, name))
        else:
            close()
    close()
    return out


def merge_priority(spans: list[Span]) -> list[Span]:
    """Resolve overlaps: same-label spans join; otherwise pattern-found beats model-found, then longer wins."""

    def rank(s: Span) -> tuple[int, int]:
        return (2 if s.label in _PATTERN_OWNED else 1, s.end - s.start)

    out: list[Span] = []
    for s in sorted(spans, key=lambda s: (s.start, -(s.end - s.start), s.label)):
        if out and s.label == out[-1].label and s.start <= out[-1].end:
            out[-1].end = max(out[-1].end, s.end)
        elif not out or s.start >= out[-1].end:
            out.append(Span(s.start, s.end, s.label, s.score))
        elif rank(s) > rank(out[-1]):
            out[-1] = Span(s.start, s.end, s.label, s.score)
    return out


# --- repairs ---------------------------------------------------------------------------------------------------


def _snap(text: str, start: int, end: int) -> tuple[int, int]:
    n = len(text)
    s, e = max(0, min(start, n)), max(0, min(end, n))
    while s > 0:
        if is_word_char(text, s - 1):
            s -= 1
        elif text[s - 1] in _CONNECT and s - 2 >= 0 and is_word_char(text, s - 2):
            s -= 1
        else:
            break
    while e < n:
        if is_word_char(text, e):
            e += 1
        elif text[e] in _CONNECT and e + 1 < n and is_word_char(text, e + 1):
            e += 1
        else:
            break
    return s, e


def snap_spans(text: str, spans: list[Span]) -> list[Span]:
    """Grow each span to whole words (the tagger works on sub-words and can stop mid-word)."""
    return merge_same_label([Span(*_snap(text, s.start, s.end), s.label, s.score) for s in spans])


def _gap_is_name_like(gap: str) -> bool:
    if gap.strip() == "":  # nothing between them, or only spaces
        return False
    if len(gap) > 20 or _BAD_GAP.search(gap):
        return False
    for token in gap.split():
        w = _trim(token, _EDGE)
        if not w:
            continue
        if w.lower() in _PARTICLES or len(w) == 1 or _upper_like(w[0]):
            continue
        return False
    return True


def bridge_name_gaps(text: str, spans: list[Span]) -> list[Span]:
    """Join two name spans separated by a short capitalised or particle-only gap ("Maria" + "de la Cruz")."""
    if not casing_is_informative(text):
        return spans
    out: list[Span] = []
    for s in by_position(spans):
        if out and out[-1].label in NAME_FAMILIES and s.label in NAME_FAMILIES and s.start >= out[-1].end and _gap_is_name_like(text[out[-1].end : s.start]):
            out[-1].end = max(out[-1].end, s.end)
        else:
            out.append(Span(s.start, s.end, s.label, s.score))
    return out


def extend_particle_names(text: str, spans: list[Span]) -> list[Span]:
    """Extend a name over following particles ("van", "de", "von") and the capitalised word after them."""
    if not casing_is_informative(text):
        return spans
    out: list[Span] = []
    for sp in by_position(spans):
        sp = Span(sp.start, sp.end, sp.label, sp.score)
        if sp.label in NAME_FAMILIES:
            words = text[sp.start : sp.end].split()
            consumed = bool(words) and _trim(words[-1], _EDGE).lower() in _ALL_PARTICLES
            pos = sp.end
            while True:
                m = _NEXT_TOKEN.search(text[pos:])
                if not m:
                    break
                token, whole = m.group(2), m.end() - m.start()
                if _trim(token, _EDGE).lower() in _ALL_PARTICLES:
                    pos += whole
                    consumed = True
                    continue
                if consumed and _upper_like(token[0]) and token[0] != token[0].lower():
                    pos += whole
                break
            sp.end = max(sp.end, pos)
        out.append(sp)
    return merge_same_label(out)


def attach_building_numbers(text: str, spans: list[Span]) -> list[Span]:
    """Add the house number written right before or after a street name."""
    out = list(spans)
    occupied = [(s.start, s.end) for s in spans]

    def free(a: int, b: int) -> bool:
        return not any(x < b and a < y for x, y in occupied)

    for s in spans:
        if s.label != "STREET_NAME":
            continue
        m = _NUMBER_AFTER.search(text[s.end :])
        if m:
            a, b = s.end + m.start(1), s.end + m.end(1)
            if free(a, b):
                out.append(Span(a, b, "BUILDING_NUMBER"))
                occupied.append((a, b))
        base = max(0, s.start - 8)
        m = _NUMBER_BEFORE.search(text[base : s.start])
        if m:
            a, b = base + m.start(1), base + m.end(1)
            if free(a, b):
                out.append(Span(a, b, "BUILDING_NUMBER"))
                occupied.append((a, b))
    return by_position(merge_same_label(out))


def redact_us_street(text: str, spans: list[Span]) -> list[Span]:
    """Recognize "123 Any Street": the number and the street, replacing what the tagger guessed there."""
    out = list(spans)
    for m in _US_STREET.finditer(text):
        (n_start, n_end), (s_start, s_end) = m.span(1), m.span(2)
        out = [s for s in out if not (s.label in ("STREET_NAME", "BUILDING_NUMBER") and max(s.start, n_start) < min(s.end, s_end))]
        out += [Span(n_start, n_end, "BUILDING_NUMBER"), Span(s_start, s_end, "STREET_NAME")]
    return by_position(merge_same_label(out))


def attach_state_codes(text: str, spans: list[Span]) -> list[Span]:
    """Recognize "WA 98109" after a city as a state and a ZIP code."""
    out = list(spans)
    occupied = [(s.start, s.end) for s in spans]

    def add(a: int, b: int, label: str) -> None:
        if not any(x < b and a < y for x, y in occupied):
            out.append(Span(a, b, label))
            occupied.append((a, b))

    for m in _STATE_ZIP.finditer(text):
        if m.group(1) in _US_STATES:
            add(*m.span(1), "STATE")
            add(*m.span(2), "ZIP_CODE")
    return by_position(merge_same_label(out))


def redact_secondary_address(text: str, spans: list[Span]) -> list[Span]:
    """Recognize "Apt 4B", "Suite 300", "Unit 12"."""
    out = list(spans)
    for m in _SECONDARY.finditer(text):
        s, e = m.span()
        out = [x for x in out if not (x.label in ("SECONDARY_ADDRESS", "BUILDING_NUMBER") and max(x.start, s) < min(x.end, e))]
        out.append(Span(s, e, "SECONDARY_ADDRESS"))
    return by_position(merge_same_label(out))


def _adjacent_names(text: str, a: Span, b: Span) -> bool:
    lo, hi = (a, b) if a.start <= b.start else (b, a)
    if hi.start < lo.end:
        return True
    gap = text[lo.end : hi.start]
    return (gap.strip() == "" and len(gap) <= 3) or _gap_is_name_like(gap)


def hysteresis(text: str, scored: list[tuple[Span, float]], high: float) -> list[Span]:
    """Keep spans scoring at least `high`, plus weaker name spans that sit next to a kept name.

    A surname scoring 0.5 beside a given name scoring 0.9 is almost certainly part of the same
    person, even though 0.5 alone would not clear the bar.
    """
    kept = [s for s, score in scored if score >= high]
    weak = [s for s, score in scored if score < high and s.label in NAME_FAMILIES]
    changed = True
    while changed and weak:
        changed = False
        for span in weak:
            if any(k.label in NAME_FAMILIES and _adjacent_names(text, span, k) for k in kept):
                kept.append(span)
                weak = [w for w in weak if (w.start, w.end, w.label) != (span.start, span.end, span.label)]
                changed = True
                break
    return kept


def resolve(pattern_spans: list[Span], model_spans: list[Span]) -> list[Span]:
    """Combine pattern and model spans. A model span that overlaps a pattern span of another label
    is dropped; one that agrees with a pattern span replaces it (the model's boundaries are tighter)."""
    suppressed: set[int] = set()
    kept_model: list[Span] = []
    for m in model_spans:
        conflict = False
        for i, d in enumerate(pattern_spans):
            if max(m.start, d.start) < min(m.end, d.end):
                if m.label == d.label:
                    suppressed.add(i)
                else:
                    conflict = True
        if not conflict:
            kept_model.append(m)
    kept_pattern = [d for i, d in enumerate(pattern_spans) if i not in suppressed]
    return sorted(merge_same_label(kept_pattern + kept_model), key=lambda s: (s.start, s.end, s.label))


# --- final tidy ------------------------------------------------------------------------------------------------


def relabel_by_context(text: str, spans: list[Span]) -> list[Span]:
    """Fix labels the surrounding words settle: a "phone number" after "account" is a bank account;
    a government ID after "driving licence" is a driver's licence."""
    out = []
    for s in spans:
        label = s.label
        left = text[max(0, s.start - 28) : s.start].lower()
        if label == "PHONE" and _ACCOUNT_LEFT.search(left):
            label = "BANK_ACCOUNT"
        elif label == "GOVERNMENT_ID" and (
            ("driv" in left and "licen" in left) or "führerschein" in left or "fuhrerschein" in left or "rijbewijs" in left or ("permis" in left and "conduire" in left)
        ):
            label = "DRIVERS_LICENSE"
        out.append(Span(s.start, s.end, label, s.score))
    return out


def clean_spans(text: str, spans: list[Span]) -> list[Span]:
    """Trim punctuation from span edges and a title ("Dr.", "Mrs") from the front of a name."""
    out: list[Span] = []
    for s in spans:
        start, end = s.start, s.end
        while end > start and text[end - 1] in _TRAIL:
            end -= 1
        while start < end and text[start] in _LEAD:
            start += 1
        if s.label in NAME_FAMILIES:
            while start < end:
                m = _TITLE.search(text[start:end])
                if not m or _trim(m.group(1), {".", "'", "’"}).lower() not in _TITLES:
                    break
                start += m.end() - m.start()
            core = _trim(text[start:end], {".", "'", "’", " "})
            if not core or core.lower() in _TITLES:
                continue
        if end > start:
            out.append(Span(start, end, s.label, s.score))
    return out
