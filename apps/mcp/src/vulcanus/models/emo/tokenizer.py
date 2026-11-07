from __future__ import annotations

import struct
import unicodedata

from vulcanus_redact.unigram import segment

MAX_PIECE_CHARS = 24


class SemTokenizer:
    """A unigram (SentencePiece-style) tokenizer read from `emo_tokenizer.bin`.

    Container: the magic "EMTK", a 2-byte version, the unknown-piece id (u32), the piece count
    k (u32), k float32 scores, k u16 byte lengths, then the pieces' UTF-8 bytes back to back.
    """

    def __init__(self, raw: bytes):
        if len(raw) < 14 or raw[:4] != b"EMTK":
            raise ValueError("not an Emo tokenizer container")
        unk, count = struct.unpack_from("<II", raw, 6)
        offset = 14
        self.scores = struct.unpack_from(f"<{count}f", raw, offset)
        offset += 4 * count
        lengths = struct.unpack_from(f"<{count}H", raw, offset)
        offset += 2 * count
        self.vocab: dict[str, int] = {}
        for piece_id, length in enumerate(lengths):
            self.vocab[raw[offset : offset + length].decode("utf-8")] = piece_id
            offset += length
        self.unk = unk
        self.unk_score = float(self.scores[unk])
        self.max_chars = min(max((len(piece) for piece in self.vocab), default=1), MAX_PIECE_CHARS)

    def encode(self, text: str) -> list[int]:
        """Split text into the highest-scoring sequence of pieces (Viterbi over a lattice)."""
        chars = "▁" + unicodedata.normalize("NFKC", text.lower()).replace(" ", "▁")
        return segment(chars, self.vocab, self.scores, unk_id=self.unk, unk_score=self.unk_score, max_piece_chars=self.max_chars)
