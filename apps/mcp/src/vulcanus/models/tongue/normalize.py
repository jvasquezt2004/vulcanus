from __future__ import annotations

import re
import unicodedata

MAX_CHARACTERS = 512

# Python's own \s, \w and \d are the specification the model was trained against.
_URL = re.compile(r"(?:https?://|www\.)\S+", re.IGNORECASE)
_EMAIL = re.compile(r"\S+@\S+\.\S+")
_MENTION = re.compile(r"[@#]\w+")
_DIGITS = re.compile(r"\d+")
_WHITESPACE = re.compile(r"\s+")

# symbols and invisible characters carry no language signal but perturb the n-gram bag
_DISCARDED = {"So", "Sk", "Cf", "Co", "Cn"}


def normalize(text: str) -> str:
    """The input cleanup the model was trained with, in its fixed order.

    NFC, drop URLs, emails, @mentions and #hashtags, drop digit runs, drop symbol and
    format characters, lowercase, collapse whitespace, cut to 512 characters. Accents are
    kept on purpose: ñ, ø, ő and ț are some of the strongest language signals there are.
    """
    text = unicodedata.normalize("NFC", text)
    for pattern in (_URL, _EMAIL, _MENTION, _DIGITS):
        text = pattern.sub(" ", text)
    text = "".join(c for c in text if unicodedata.category(c) not in _DISCARDED)
    text = _WHITESPACE.sub(" ", text.lower()).strip()
    return text[:MAX_CHARACTERS]
