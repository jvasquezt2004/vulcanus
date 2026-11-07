from __future__ import annotations

import struct
import unicodedata

from vulcanus_redact.unigram import segment

# sentencepiece "nmt_nfkc" normalization: control characters are dropped and these
# whitespace-like characters become a plain space before NFKC is applied
_CONTROL = {*range(0x01, 0x09), 0x0B, *range(0x0E, 0x20), 0x7F, 0x8F, 0x9F}
_SPACES = {0x09, 0x0A, 0x0C, 0x0D, 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x2581, 0x3000, 0xFEFF, 0xFFFD, *range(0x2000, 0x2010)}
_FULLWIDTH_TILDE = "～"


def nmt_normalize(text: str) -> str:
    cleaned = "".join(" " if ord(c) in _SPACES else c for c in text if ord(c) not in _CONTROL)
    # NFKC would turn the fullwidth tilde into "~"; the reference keeps it as it is
    return _FULLWIDTH_TILDE.join(unicodedata.normalize("NFKC", part) for part in cleaned.split(_FULLWIDTH_TILDE))


class Tokenizer:
    """The XLM-R / bge-m3 SentencePiece Unigram tokenizer, read from `gist_tokenizer.bin`.

    Container: the magic "GSTK", a version byte, then i32 unknown id, bos id, eos id and piece
    count k, k float32 scores, k u16 byte lengths and the pieces' UTF-8 bytes back to back.
    Only the content sub-words are returned (no <s> or </s>); Gist averages them directly.
    """

    def __init__(self, raw: bytes):
        if len(raw) < 21 or raw[:4] != b"GSTK":
            raise ValueError("not a Gist tokenizer container")
        self.unk, _bos, _eos, count = struct.unpack_from("<iiii", raw, 5)
        offset = 21
        self.scores = struct.unpack_from(f"<{count}f", raw, offset)
        offset += 4 * count
        lengths = struct.unpack_from(f"<{count}H", raw, offset)
        offset += 2 * count
        self.vocab: dict[str, int] = {}
        for piece_id, length in enumerate(lengths):
            self.vocab[raw[offset : offset + length].decode("utf-8")] = piece_id
            offset += length
        if offset != len(raw):
            raise ValueError("Gist tokenizer container is malformed")
        self.max_chars = min(max(len(piece) for piece in self.vocab), 32)
        self.unk_penalty = float(min(self.scores)) - 10.0

    def encode(self, text: str) -> list[int]:
        """Sub-word ids for `text`: the highest-scoring split (Viterbi), unknowns penalized."""
        # sentencepiece also trims the text and collapses runs of spaces
        words = nmt_normalize(text).split(" ")
        chars = "▁" + "▁".join(w for w in words if w)
        return segment(chars, self.vocab, self.scores, unk_id=self.unk, unk_score=self.unk_penalty, max_piece_chars=self.max_chars)
