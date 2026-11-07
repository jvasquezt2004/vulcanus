"""Telling speakers apart across the pieces of a long recording.

A long recording is cut into pieces and each piece is diarized on its own, so "query 3" in one
piece and "query 3" in the next are unrelated. To join them, each lane (a query that spoke in a
piece) gets a voice print from the stretches where it spoke alone, and lanes with similar voices are
clustered into one speaker.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass

import numpy as np
import numpy.typing as npt

Vector = npt.NDArray[np.float32]


@dataclass(frozen=True)
class LabelledTurn:
    start: float
    end: float
    label: int


@dataclass(frozen=True)
class Piece:
    first: int
    end: int

    @property
    def frames(self) -> int:
        return self.end - self.first


def cut(frames: int, window: int) -> list[Piece]:
    """Cover `frames` end to end with pieces of at most `window` frames."""
    if frames <= window:
        return [Piece(0, max(frames, 0))]
    return [Piece(first, min(first + window, frames)) for first in range(0, frames, window)]


def join_touching(turns: list[LabelledTurn]) -> list[LabelledTurn]:
    """Merge turns of one label that touch or overlap."""
    out: list[LabelledTurn] = []
    for turn in sorted(turns, key=lambda t: (t.label, t.start)):
        if out and out[-1].label == turn.label and turn.start <= out[-1].end + 1e-6:
            out[-1] = LabelledTurn(out[-1].start, max(out[-1].end, turn.end), turn.label)
        else:
            out.append(turn)
    return out


def unit(v: Vector) -> Vector:
    return v / (np.float32(np.linalg.norm(v)) + np.float32(1e-8))


# --- the voice graph reads the recording in overlapping windows --------------------------------------------------


@dataclass(frozen=True)
class VoiceWindow:
    start: int  # first mel frame the window reads
    keep_low: int  # columns of the output to keep: [keep_low, keep_high)
    keep_high: int
    place_low: int  # where the first kept column lands in the recording's columns


def windows(mel_frames: int, width: int, margin: int, per_column: int) -> list[VoiceWindow]:
    """Windows of `width` frames that overlap by twice `margin`; only each window's middle is kept
    (the edges lack context), so every column of the recording is taken from exactly one window."""
    columns = mel_frames // per_column
    if mel_frames <= width:
        return [VoiceWindow(0, 0, columns, 0)]
    out: list[VoiceWindow] = []
    kept = start = 0
    while kept < columns:
        last = start + width >= mel_frames
        if last:
            start = mel_frames - width
        end = columns if last else (start + width - margin) // per_column
        out.append(VoiceWindow(start, kept - start // per_column, end - start // per_column, kept))
        kept = end
        start += width - 2 * margin
    return out


def column_mask(solo: npt.NDArray[np.floating], offset: int, columns: int, per_column: int) -> npt.NDArray[np.bool_]:
    """Which voice columns belong to a lane: those where at least half the frames are the lane alone."""
    out = np.zeros(columns, dtype=bool)
    first, last = max(offset // per_column, 0), min((offset + len(solo) + per_column - 1) // per_column, columns)
    for c in range(first, last):
        t = c * per_column + np.arange(per_column) - offset
        t = t[(t >= 0) & (t < len(solo))]
        out[c] = 2 * int((solo[t] > 0).sum()) >= per_column
    return out


# --- voice prints -------------------------------------------------------------------------------------------------


class Embedding:
    """A linear layer from a lane's pooled statistics (mean and standard deviation of its voice columns)
    to a 256-number voice print. Container `who_embed.f16`: u32 out, u32 in, then the out*in weights and
    out biases as little-endian float16."""

    def __init__(self, raw: bytes):
        out, inner = struct.unpack_from("<II", raw, 0)
        if out == 0 or inner == 0 or inner % 2 or len(raw) != 8 + 2 * (out * inner + out):
            raise ValueError("the embedding file does not match its header")
        values = np.frombuffer(raw, "<f2", out * inner + out, 8).astype(np.float32)
        self.weight = values[: out * inner].reshape(out, inner)
        self.bias = values[out * inner :]
        self.columns = inner // 2

    def pool(self) -> "Pool":
        return Pool(self.columns)

    def embed(self, pool: "Pool") -> Vector | None:
        """The unit-length voice print of a lane, or None if it was heard in fewer than two columns."""
        if pool.count < 2:
            return None
        n = pool.count
        mean = pool.total / n
        std = np.sqrt(np.maximum((pool.squares - n * mean * mean) / (n - 1), 0))
        stats = np.concatenate([mean, std]).astype(np.float32)
        return unit((self.bias + self.weight @ stats).astype(np.float32))


class Pool:
    def __init__(self, columns: int):
        self.total = np.zeros(columns, np.float64)
        self.squares = np.zeros(columns, np.float64)
        self.count = 0

    def add(self, values: npt.NDArray[np.floating]) -> None:
        x = values.astype(np.float64)
        self.total += x
        self.squares += x * x
        self.count += 1


# --- joining lanes ------------------------------------------------------------------------------------------------


def average_linkage(vectors: list[Vector], cosine: float) -> list[int]:
    """Cluster unit vectors bottom-up: repeatedly merge the two closest clusters (distance = 1 - cosine,
    averaged over their members) until the closest pair is farther apart than `1 - cosine`.
    Labels are numbered by first appearance."""
    n = len(vectors)
    if n <= 1:
        return [0] * n
    threshold = 1 - cosine
    distance = 1 - np.array([[float(np.dot(a, b)) for b in vectors] for a in vectors], dtype=np.float32)
    size = [1] * n
    alive = [True] * n
    member = list(range(n))
    while True:
        best, pair = np.inf, (-1, -1)
        for a in range(n):
            if not alive[a]:
                continue
            for b in range(a + 1, n):
                if alive[b] and distance[a, b] < best:
                    best, pair = distance[a, b], (a, b)
        if pair[0] < 0 or best >= threshold:
            break
        a, b = pair
        for c in range(n):
            if alive[c] and c != a and c != b:
                merged = (size[a] * distance[a, c] + size[b] * distance[b, c]) / (size[a] + size[b])
                distance[a, c] = distance[c, a] = merged
        size[a] += size[b]
        alive[b] = False
        member = [a if m == b else m for m in member]
    numbered: dict[int, int] = {}
    return [numbered.setdefault(m, len(numbered)) for m in member]


def nearest(turns: list[LabelledTurn], candidates: list[list[LabelledTurn]], lanes: list[int]) -> int:
    """The candidate lane closest in time to `turns`: the smallest gap between any two of their turns
    (an overlap counts as none), and among equals the one with the most overlap."""
    best, best_gap, best_overlap = lanes[0], np.inf, -np.inf
    for candidate, lane in zip(candidates, lanes):
        gap, overlap = np.inf, 0.0
        for a in turns:
            for b in candidate:
                shared = min(a.end, b.end) - max(a.start, b.start)
                gap = min(gap, max(0.0, -shared))
                overlap += max(0.0, shared)
        if gap < best_gap or (gap == best_gap and overlap > best_overlap):
            best, best_gap, best_overlap = lane, gap, overlap
    return best


def first_appearance(labels: list[int]) -> list[int]:
    numbered: dict[int, int] = {}
    return [numbered.setdefault(label, len(numbered)) for label in labels]
