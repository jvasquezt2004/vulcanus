from __future__ import annotations

import math
from typing import Literal, Mapping, Sequence

import numpy as np
from pydantic import BaseModel, Field

Level = Literal["recommended", "strict"]
CUTOFF = {"recommended": 0.5, "strict": 0.9}


class Box(BaseModel):
    """A rectangle as fractions of the image, (0, 0) top-left."""

    x0: float
    y0: float
    x1: float
    y1: float

    @property
    def width(self) -> float:
        return self.x1 - self.x0

    @property
    def height(self) -> float:
        return self.y1 - self.y0


class Point(BaseModel):
    x: float
    y: float


class Pose(BaseModel):
    """Head angles in degrees."""

    yaw: float
    pitch: float
    roll: float


class Detection(BaseModel):
    label: str
    confidence: float
    box: Box


class Crop(BaseModel):
    box: Box
    score: float


class Scores(BaseModel):
    """Each is a percentile: 0.81 means better than 81% of photos."""

    aesthetic: float
    keeper: float
    cover: float


class DuplicateRule(BaseModel):
    similarity: float
    window_seconds: float
    window_seconds_people: float


class Face(BaseModel):
    box: Box
    detection_confidence: float
    landmarks: list[Point]
    pose: Pose
    quality: float
    confidences: dict[str, float]  # tag -> 0..1

    def has(self, tag: str, level: Level = "recommended") -> bool:
        return self.confidences.get(tag, 0.0) >= CUTOFF[level]


class Analysis(BaseModel):
    """What the model found in one photo. Parts of the analysis that were not requested are None, and
    tags that depend on them are absent (which is different from false)."""

    model: str
    width: int
    height: int
    confidences: dict[str, float]  # every tag -> 0..1; 0.5 is the recommended cutoff and 0.9 a strict one
    kind: str | None = None  # the photo's type: photo, selfie, screenshot, document...
    scores: Scores | None = None
    rotation: int | None = None  # clockwise degrees the photo is turned, if it is; turn it back by this much
    embedding: list[float] | None = None
    people: list[Detection] | None = None
    pets: list[Detection] | None = None
    faces: list[Face] | None = None
    crops: list[Crop] | None = None  # best first
    duplicates: DuplicateRule | None = None
    details: dict | None = Field(default=None, exclude=True)  # the raw model outputs; not serialized

    def confidence(self, tag: str) -> float | None:
        return self.confidences.get(tag)

    def has(self, tag: str, level: Level = "recommended") -> bool:
        return self.confidences.get(tag, 0.0) >= CUTOFF[level]

    def tags(self, level: Level = "recommended") -> list[str]:
        """The tags at or above the cutoff, most confident first."""
        found = [(tag, c) for tag, c in self.confidences.items() if c >= CUTOFF[level]]
        return [tag for tag, _ in sorted(found, key=lambda item: (-item[1], item[0]))]

    def similarity(self, other: "Analysis") -> float | None:
        """Cosine similarity of the two photos' embeddings (they are unit length)."""
        if self.embedding is None or other.embedding is None or len(self.embedding) != len(other.embedding):
            return None
        return float(np.dot(self.embedding, other.embedding))

    def best_crop(self, aspect: float) -> Box | None:
        """The best-scoring crop whose width:height (in pixels) is within 10% of `aspect`; failing that,
        the best crop widened or narrowed about its centre and kept inside the photo."""
        if not self.crops or aspect <= 0:
            return None
        best = self.crops[0]

        def pixel_aspect(b: Box) -> float:
            return b.width * self.width / max(b.height * self.height, 1e-9)

        for crop in self.crops:
            if abs(math.log(pixel_aspect(crop.box) / aspect)) <= math.log(1.1):
                return crop.box
        w, h = best.box.width, best.box.height
        target = aspect * self.height / self.width
        if w / h > target:
            w = h * target
        else:
            h = w / target
        if w > 1:
            h, w = h / w, 1.0
        if h > 1:
            w, h = w / h, 1.0
        cx = min(max((best.box.x0 + best.box.x1) / 2, w / 2), 1 - w / 2)
        cy = min(max((best.box.y0 + best.box.y1) / 2, h / 2), 1 - h / 2)
        return Box(x0=cx - w / 2, y0=cy - h / 2, x1=cx + w / 2, y1=cy + h / 2)


# --- across photos ---------------------------------------------------------------------------------------------------


def _rank(a: Analysis) -> list[float]:
    """How good a photo is to keep: nobody's eyes closed, then face quality (to a tenth), then the keeper score."""
    faces = [f for f in a.faces or [] if f.detection_confidence >= 0.5]
    area = sum(f.box.width * f.box.height for f in faces)
    quality = sum(f.quality * f.box.width * f.box.height for f in faces) / max(area, 1e-9) if faces else 0.5
    return [0.0 if a.has("eyes_closed") else 1.0, round(quality * 10) / 10, a.scores.keeper if a.scores else 0.0]


def _better(a: Analysis, than: Analysis) -> bool:
    return _rank(a) > _rank(than)


def best(analyses: Sequence[Analysis]) -> int | None:
    """The index of the photo to keep from a set (the first, among equals)."""
    winner: int | None = None
    for i, a in enumerate(analyses):
        if winner is None or _better(a, analyses[winner]):
            winner = i
    return winner


def similar(photo: Analysis, analyses: Sequence[Analysis], limit: int = 20) -> list[tuple[int, float]]:
    """(index, similarity) of the photos most like `photo`, best first."""
    found = [(i, s) for i, a in enumerate(analyses) if (s := photo.similarity(a)) is not None]
    return sorted(found, key=lambda item: -item[1])[: max(0, limit)]


def duplicates(analyses: Sequence[Analysis], dates: Sequence[float | None] | None = None) -> list[list[int]]:
    """Groups of near-duplicate photos, each best first. With capture times (seconds), only photos taken
    within a few seconds of each other count (a little longer when people are in them)."""
    n = len(analyses)
    parent = list(range(n))

    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    order = sorted((i for i in range(n) if dates is not None and i < len(dates) and dates[i] is not None), key=lambda i: dates[i]) if dates is not None else list(range(n))  # type: ignore[index]
    for k, i in enumerate(order):
        rule = analyses[i].duplicates
        if rule is None or analyses[i].embedding is None:
            continue
        for j in order[k + 1 :]:
            if dates is not None and dates[i] is not None and dates[j] is not None:
                gap = dates[j] - dates[i]  # type: ignore[operator]
                people = analyses[i].has("people") or analyses[j].has("people")
                if gap > max(rule.window_seconds, rule.window_seconds_people):
                    break
                if gap > (rule.window_seconds_people if people else rule.window_seconds):
                    continue
            s = analyses[i].similarity(analyses[j])
            if s is not None and s >= rule.similarity:
                parent[root(j)] = root(i)

    groups: dict[int, list[int]] = {}
    for i in range(n):
        if analyses[i].embedding is not None:
            groups.setdefault(root(i), []).append(i)

    def best_first(group: list[int]) -> list[int]:
        # sort so a better photo comes first; the original order breaks ties
        import functools

        return sorted(group, key=functools.cmp_to_key(lambda a, b: -1 if _better(analyses[a], analyses[b]) else 1 if _better(analyses[b], analyses[a]) else 0))

    return sorted((best_first(g) for g in groups.values() if len(g) > 1), key=lambda g: g[0])
