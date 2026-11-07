from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

import numpy as np
import numpy.typing as npt


@dataclass(frozen=True)
class Stretch:
    """One query speaking over frames [first, end)."""

    query: int
    first: int
    end: int


@dataclass(frozen=True)
class Decision:
    """Who is speaking, from the graph's per-query presence and per-frame masks (both probabilities).

    A query is a speaker where its presence is above `presence_threshold`. It speaks in a frame where
    its activity is above `mask_threshold`: the mask alone (`rule="mask"`) or the mask times presence
    (`"product"`). With `pool > 1`, activity is averaged over groups of that many frames first.
    """

    presence_threshold: float
    mask_threshold: float
    rule: Literal["mask", "product"] = "mask"
    pool: int = 1

    def stretches(self, presence: npt.NDArray[np.floating], masks: npt.NDArray[np.floating]) -> list[Stretch]:
        out: list[Stretch] = []
        frames = masks.shape[1]
        for query in np.flatnonzero(presence > self.presence_threshold):
            activity = masks[query] * presence[query] if self.rule == "product" else masks[query].copy()
            if self.pool > 1:
                grouped = activity.copy()
                for start in range(0, frames, self.pool):
                    grouped[start : start + self.pool] = activity[start : start + self.pool].mean()
                activity = grouped
            on = activity > self.mask_threshold
            padded = np.concatenate([[False], on, [False]])
            changes = np.flatnonzero(padded[1:] != padded[:-1])
            for first, end in zip(changes[::2], changes[1::2]):
                out.append(Stretch(int(query), int(first), int(end)))
        return out


@dataclass(frozen=True)
class FrameClock:
    """Frame f is centred `first_centre + step * f` seconds in and spans one step."""

    step: float
    first_centre: float

    def centre(self, frame: int) -> float:
        return self.first_centre + self.step * frame

    def bounds(self, stretch: Stretch) -> tuple[float, float]:
        return max(self.centre(stretch.first) - self.step / 2, 0.0), self.centre(stretch.end - 1) + self.step / 2


def sigmoid(z: npt.NDArray[np.floating]) -> npt.NDArray[np.float32]:
    return (1 / (1 + np.exp(-z))).astype(np.float32)
