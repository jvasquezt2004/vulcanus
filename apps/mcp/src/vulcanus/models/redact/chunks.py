from __future__ import annotations

from vulcanus.models.redact.spans import is_space, is_word_char

MAX_CHARS = 150  # the tagger was trained on short strings, so long text is fed in sentence-packed chunks
CARRY = 1  # chunks start one sentence before the previous one ended, so a name on a boundary is seen whole

_TERMINATORS = set(".!?…;։؟۔।॥")
_SPACELESS = set("。！？．")  # CJK full stops end a sentence with no space after them
_CLOSERS = set(")]}\"'’”»」』")
# a period after these does not end the sentence: "Dr. Emily Chen" must stay whole
_ABBREVIATIONS = {
    "mr", "mrs", "ms", "mx", "dr", "prof", "st", "jr", "sr", "sra", "srta", "mme", "mlle", "hr", "fr", "dhr", "mevr",
    "sig", "nr", "vs", "etc", "eg", "ie", "inc", "ltd", "co",
}  # fmt: skip


def ranges(text: str, max_chars: int = MAX_CHARS, carry: int = CARRY) -> list[tuple[int, int]]:
    """[start, end) character ranges that together cover `text`, each at most `max_chars` long,
    made of whole sentences where possible. Consecutive ranges overlap by `carry` sentences."""
    n = len(text)
    if n <= max_chars:
        return [(0, n)] if n else []
    pieces = [piece for sentence in sentences(text) for piece in _cut(sentence, text, max(1, max_chars))]
    out: list[tuple[int, int]] = []
    i = 0
    while i < len(pieces):
        j = i
        while j + 1 < len(pieces) and pieces[j + 1][1] - pieces[i][0] <= max_chars:
            j += 1
        out.append((pieces[i][0], pieces[j][1]))
        if j == len(pieces) - 1:
            break
        i = max(i + 1, j + 1 - carry)
    return out


def sentences(text: str) -> list[tuple[int, int]]:
    out: list[tuple[int, int]] = []
    n, start = len(text), 0

    def emit(end: int) -> None:
        nonlocal start
        s, e = start, end
        while s < e and is_space(text, s):
            s += 1
        while e > s and is_space(text, e - 1):
            e -= 1
        if e > s:
            out.append((s, e))
        start = end

    i = 0
    while i < n:
        c = text[i]
        if c == "\n":
            emit(i)
        elif c in _SPACELESS:
            e = i + 1
            while e < n and text[e] in _CLOSERS:
                e += 1
            emit(e)
            i = e
            continue
        elif c in _TERMINATORS:
            e = i + 1
            while e < n and (text[e] in _TERMINATORS or text[e] in _CLOSERS):
                e += 1
            if (e == n or is_space(text, e)) and not (c == "." and _is_abbreviation(text, i)):
                emit(e)
                i = e
                continue
        i += 1
    emit(n)
    return out


def _is_abbreviation(text: str, i: int) -> bool:
    s = i
    while s > 0 and (is_word_char(text, s - 1) or text[s - 1] == "."):
        s -= 1
    word = text[s:i].replace(".", "")
    return (len(word) == 1 and word.isalpha()) or word.lower() in _ABBREVIATIONS


def _cut(span: tuple[int, int], text: str, limit: int) -> list[tuple[int, int]]:
    """Split a sentence longer than `limit` at spaces."""
    start, end = span
    if end - start <= limit:
        return [span]
    out: list[tuple[int, int]] = []
    s = start
    while end - s > limit:
        e = s + limit
        while e > s + 1 and not is_space(text, e):
            e -= 1
        if e <= s + 1:
            e = s + limit
        out.append((s, e))
        s = e
        while s < end and is_space(text, s):
            s += 1
    if s < end:
        out.append((s, end))
    return out
