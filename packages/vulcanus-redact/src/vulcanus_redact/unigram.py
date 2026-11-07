from __future__ import annotations

import struct
import unicodedata
from typing import Mapping, Sequence


def segment_spans(
    chars: str,
    vocab: Mapping[str, int],
    scores: Sequence[float],
    *,
    unk_id: int,
    unk_score: float,
    max_piece_chars: int,
) -> list[tuple[int, int, int]]:
    """Split `chars` into the vocabulary pieces with the highest total score (Viterbi).

    This is the decoding step of a SentencePiece Unigram tokenizer. Position i of the lattice
    holds the best-scoring way to cover the first i characters; each step tries every piece
    that ends there (up to `max_piece_chars` long) and keeps the best. A character no piece
    covers costs `unk_score` and becomes `unk_id`. Ties keep the piece that starts earliest.
    The caller does the normalization (and adds the leading "▁").

    Returns (piece_id, start, end) for each piece, where start and end index into `chars`.
    """
    n = len(chars)
    best = [-1e18] * (n + 1)
    best[0] = 0.0
    back_pos = [-1] * (n + 1)
    back_id = [-1] * (n + 1)
    for i in range(1, n + 1):
        for j in range(max(0, i - max_piece_chars), i):
            piece_id = vocab.get(chars[j:i])
            if piece_id is not None:
                score = best[j] + float(scores[piece_id])
                if score > best[i]:
                    best[i], back_pos[i], back_id[i] = score, j, piece_id
        if best[i - 1] + unk_score > best[i]:
            best[i], back_pos[i], back_id[i] = best[i - 1] + unk_score, i - 1, unk_id
    pieces: list[tuple[int, int, int]] = []
    i = n
    while i > 0:
        pieces.append((back_id[i], back_pos[i], i))
        i = back_pos[i]
    return pieces[::-1]


def segment(chars: str, vocab: Mapping[str, int], scores: Sequence[float], *, unk_id: int, unk_score: float, max_piece_chars: int) -> list[int]:
    """`segment_spans`, keeping only the piece ids."""
    return [piece_id for piece_id, _, _ in segment_spans(chars, vocab, scores, unk_id=unk_id, unk_score=unk_score, max_piece_chars=max_piece_chars)]


class RdtkTokenizer:
    """The XLM-RoBERTa SentencePiece Unigram tokenizer in the "RDTK" container, as shipped by Clips and Redact.

    Container: the magic "RDTK", a version byte, then i32 unknown id, bos id, eos id and piece
    count k, k float32 scores, k u16 byte lengths and the pieces' UTF-8 bytes back to back.
    """

    def __init__(self, raw: bytes):
        if len(raw) < 21 or raw[:4] != b"RDTK":
            raise ValueError("not an RDTK tokenizer container")
        self.unk, self.bos, self.eos, count = struct.unpack_from("<iiii", raw, 5)
        offset = 21
        if count <= 0 or count > (len(raw) - offset) // 6:
            raise ValueError("tokenizer container is malformed")
        self.scores = struct.unpack_from(f"<{count}f", raw, offset)
        offset += 4 * count
        lengths = struct.unpack_from(f"<{count}H", raw, offset)
        offset += 2 * count
        self.vocab: dict[str, int] = {}
        for piece_id, length in enumerate(lengths):
            if length > len(raw) - offset:
                raise ValueError("tokenizer container is truncated")
            self.vocab[raw[offset : offset + length].decode("utf-8")] = piece_id
            offset += length
        if offset != len(raw) or not all(0 <= i < count for i in (self.unk, self.bos, self.eos)):
            raise ValueError("tokenizer container is malformed")
        self.max_chars = min(max(len(piece) for piece in self.vocab), 32)
        self.unk_penalty = float(min(self.scores)) - 10.0

    def pieces(self, text: str) -> list[tuple[int, str]]:
        """(piece_id, surface text) for each piece. The surface keeps the leading "▁" of a word."""
        # sentencepiece also trims the text and collapses runs of spaces
        words = unicodedata.normalize("NFKC", text).split(" ")
        chars = "▁" + "▁".join(w for w in words if w)
        spans = segment_spans(chars, self.vocab, self.scores, unk_id=self.unk, unk_score=self.unk_penalty, max_piece_chars=self.max_chars)
        return [(piece_id, chars[start:end]) for piece_id, start, end in spans]

    def tokenize(self, text: str) -> list[int]:
        return [piece_id for piece_id, _ in self.pieces(text)]

    def encode(self, text: str, max_length: int) -> list[int]:
        """<s>, the pieces, </s>. Over `max_length`, the pieces are cut but </s> is kept, as the
        model saw it in training; cutting the sequence plainly would swap it for a content token."""
        if max_length <= 0:
            return []
        ids = [self.bos, *self.tokenize(text), self.eos]
        return ids if len(ids) <= max_length else ids[: max_length - 1] + [self.eos]
