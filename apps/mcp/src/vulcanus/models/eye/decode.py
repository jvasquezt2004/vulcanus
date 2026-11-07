"""Reading the detection heads: turning heatmaps into boxes."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Sequence

import numpy as np
import numpy.typing as npt

Array = npt.NDArray[np.float32]


def sigmoid(x: Any) -> Any:
    """1 / (1 + e^-x), for a number or an array."""
    return 1 / (1 + np.exp(-x))


def softmax(x: Sequence[float] | np.ndarray) -> list[float]:
    e = np.exp(np.asarray(x, dtype=np.float64) - np.max(x))
    return (e / e.sum()).tolist()


def named(names: Sequence[str], values: Sequence[float] | np.ndarray) -> dict[str, float]:
    return {name: float(value) for name, value in zip(names, values)}


@dataclass
class Candidate:
    label: int
    confidence: float
    x0: float
    y0: float
    x1: float
    y1: float
    landmarks: list[tuple[float, float]] = field(default_factory=list)

    @property
    def area(self) -> float:
        return max(0.0, self.x1 - self.x0) * max(0.0, self.y1 - self.y0)


def peaks(heatmap: Array, k: int, threshold: float) -> list[tuple[int, int, int, float]]:
    """Local maxima of a (classes, h, w) heatmap of logits: (class, y, x, probability), best first.

    A cell is a peak when no cell around it is strictly higher. The k best are kept, then those
    under `threshold` are dropped."""
    padded = np.pad(heatmap, ((0, 0), (1, 1), (1, 1)), constant_values=-np.inf)
    h, w = heatmap.shape[1:]
    around = np.max([padded[:, dy : dy + h, dx : dx + w] for dy in range(3) for dx in range(3)], axis=0)
    classes, ys, xs = np.nonzero(heatmap >= around)
    probability = sigmoid(heatmap[classes, ys, xs].astype(np.float64))
    order = np.argsort(-probability, kind="stable")[:k]
    return [(int(classes[i]), int(ys[i]), int(xs[i]), float(probability[i])) for i in order if probability[i] >= threshold]


def boxes(heatmap: Array, size: Array, offset: Array) -> list[Candidate]:
    """Person or pet boxes, as fractions of the image. Each head has a (classes, h, w) heatmap, a
    (2, h, w) size (log width and height, in cells) and a (2, h, w) sub-cell offset."""
    h, w = heatmap.shape[1:]
    out = []
    for c, y, x, p in peaks(heatmap, 20, 0.05):
        cx, cy = (x + float(offset[0, y, x])) / w, (y + float(offset[1, y, x])) / h
        bw, bh = math.exp(float(size[0, y, x])) / w, math.exp(float(size[1, y, x])) / h
        out.append(Candidate(c, p, cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2))
    return out


def faces(heatmap: Array, size: Array, offset: Array, landmarks: Array, stride: float = 4) -> list[Candidate]:
    """Face boxes in the letterboxed frame's pixels, with five landmarks each."""
    out = []
    for _, y, x, p in peaks(heatmap, 300, 0.05):
        cx, cy = (x + float(offset[0, y, x])) * stride, (y + float(offset[1, y, x])) * stride
        bw, bh = math.exp(float(size[0, y, x])) * stride, math.exp(float(size[1, y, x])) * stride
        points = [(cx + float(landmarks[2 * j, y, x]) * bw, cy + float(landmarks[2 * j + 1, y, x]) * bh) for j in range(5)]
        out.append(Candidate(0, p, cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2, points))
    return out


def _intersection(a: Candidate, b: Candidate) -> float:
    return Candidate(0, 0, max(a.x0, b.x0), max(a.y0, b.y0), min(a.x1, b.x1), min(a.y1, b.y1)).area


def iou(a: Candidate, b: Candidate) -> float:
    inter = _intersection(a, b)
    union = a.area + b.area - inter
    return inter / union if union > 0 else 0.0


def inside(a: Candidate, b: Candidate) -> float:
    """How much of `a` lies within `b`."""
    return _intersection(a, b) / a.area if a.area > 0 else 0.0


def nms(candidates: Sequence[Candidate], iou_threshold: float, contain: float | None = None, ratio: float = 0.5) -> list[Candidate]:
    """Non-maximum suppression: strongest first, dropping a box of the same label that overlaps a kept one
    by `iou_threshold`, or that sits mostly (`contain`) inside a kept box and is under `ratio` times as confident."""
    keep: list[Candidate] = []
    for d in sorted(candidates, key=lambda c: -c.confidence):
        if not any(
            k.label == d.label
            and (iou(k, d) >= iou_threshold or (contain is not None and inside(d, k) >= contain and d.confidence < ratio * k.confidence))
            for k in keep
        ):
            keep.append(d)
    return keep
