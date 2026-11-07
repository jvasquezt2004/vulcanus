"""Turning the model's raw outputs into calibrated tag confidences, from the rules in `eye_meta.json`.

Two kinds of tag. A *model tag* reads one output of the network and maps it through a calibration curve
(piecewise-linear knots), so that 0.5 means the same thing for every tag. A *rule tag* is computed from
other tags and signals (for example `blurry` needs the sharpness score, the faces and the photo tags).
Face tags are rules over one face's readings.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Mapping, Sequence

from vulcanus.models.eye.results import Box


class Unknown(Exception):
    """A rule needs something that wasn't computed (a part of the analysis was left out)."""


@dataclass(frozen=True)
class Threshold:
    above: bool
    value: float
    strict: float | None

    def confidence(self, x: float | None) -> float:
        """1 or 0 at the threshold, or, with a `strict` cutoff, a ramp: 0.5 at the threshold, 0.9 at `strict`."""
        if x is None:
            return 0.0
        if self.strict is None:
            return 1.0 if (x >= self.value if self.above else x <= self.value) else 0.0
        c = 0.5 + 0.4 * ((x - self.value) if self.above else (self.value - x)) / abs(self.strict - self.value)
        return min(max(c, 0.0), 1.0)


@dataclass(frozen=True)
class FaceInput:
    box: Box
    confidence: float
    is_real: float
    signals: Mapping[str, float]


@dataclass(frozen=True)
class _Counted:
    signals: Mapping[str, float]
    tags: Mapping[str, float]
    prominent: bool
    side: float


def _threshold(rule: Mapping[str, Any]) -> Threshold:
    above = rule.get("above")
    value = above if above is not None else rule["below"]
    return Threshold(above is not None, float(value), rule.get("strict"))


def interpolate(x: float, knots: Sequence[Sequence[float]]) -> float:
    """Piecewise-linear lookup through `knots` (x, y), flat beyond both ends."""
    if not knots:
        return x
    if x <= knots[0][0]:
        return knots[0][1]
    for (xa, ya), (xb, yb) in zip(knots, knots[1:]):
        if x <= xb:
            return yb if xb == xa else ya + (yb - ya) * (x - xa) / (xb - xa)
    return knots[-1][1]


class TagSpec:
    def __init__(self, spec: Mapping[str, Any]):
        self.model: list[dict] = spec["model"]
        self.photo: list[dict] = spec["photo"]
        self.face: list[dict] = spec["face"]
        self.face_filter: dict = spec["faces"]
        self.scores: dict = spec.get("scores", {})
        self.duplicates: dict | None = spec.get("duplicates")

    def percentile(self, probability: float, score: Mapping[str, float]) -> float:
        """Where a raw probability falls among photos, 0..1, from the score's median and scale (in logits)."""
        p = min(max(probability, 1e-6), 1 - 1e-6)
        z = (math.log(p / (1 - p)) - score["median"]) / score["scale"]
        return 0.5 * (1 + math.erf(z / math.sqrt(2)))

    def confidence(self, rule: Mapping[str, Any], signals: Mapping[str, float | None], tags: Mapping[str, float], faces: Sequence[_Counted] | None) -> float:
        if "all" in rule:
            return min((self.confidence(r, signals, tags, faces) for r in rule["all"]), default=0.0)
        if "any" in rule:
            return max((self.confidence(r, signals, tags, faces) for r in rule["any"]), default=0.0)
        if "not" in rule:
            return 1 - self.confidence(rule["not"], signals, tags, faces)
        if "tag" in rule:
            if rule["tag"] not in tags:
                raise Unknown
            return tags[rule["tag"]]
        prominent = rule.get("scope") == "prominent_faces"
        for key, reduce in (("any_face", max), ("all_faces", min)):
            if key in rule:
                if faces is None:
                    raise Unknown
                values = [self.confidence(rule[key], f.signals, f.tags, None) for f in faces if not prominent or f.prominent]
                return reduce(values) if values else 0.0
        if "count" in rule:
            if faces is None:
                raise Unknown
            only = rule["count"] == "prominent_faces"
            return _threshold(rule).confidence(float(sum(1 for f in faces if not only or f.prominent)))
        if "signal" in rule:
            if rule["signal"] not in signals:
                raise Unknown
            return _threshold(rule).confidence(signals[rule["signal"]])
        raise ValueError(f"unknown tag rule: {rule}")

    def evaluate(
        self,
        outputs: Mapping[str, Sequence[float]] | None,
        sharpness: float | None,
        faces: Sequence[FaceInput] | None,
        width: int,
        height: int,
    ) -> tuple[dict[str, float], list[dict[str, float]] | None]:
        """(photo tags, per-face tags). Parts that were not computed leave their tags out (not false)."""
        tags: dict[str, float] = {}
        if outputs is not None:
            for t in self.model:
                o = outputs.get(t["output"])
                if o is None:
                    continue
                if t.get("indices") is not None:
                    if not all(i < len(o) for i in t["indices"]):
                        continue
                    x = sum(float(o[i]) for i in t["indices"])
                elif t.get("turned"):
                    x = max((float(v) for v in o[1:]), default=0.0)  # rotated: the biggest of the three turned classes
                elif t.get("index") is not None and t["index"] < len(o):
                    x = float(o[t["index"]])
                else:
                    continue
                tags[t["id"]] = interpolate(x, t["curve"])

        face_tags: list[dict[str, float]] | None = None
        counted: list[_Counted] | None = None
        if faces is not None:
            face_tags, counted = [], []
            long = max(width, height)
            for f in faces:
                own: dict[str, float] = {}
                for t in self.face:
                    try:
                        own[t["id"]] = self.confidence(t["rule"], dict(f.signals), own, None)
                    except Unknown:
                        own[t["id"]] = 0.0
                face_tags.append(own)
                side = max(f.box.width * width, f.box.height * height) / long
                flt = self.face_filter
                if f.confidence >= flt["min_confidence"] and side >= flt["min_size"] and f.is_real >= flt["min_real"]:
                    counted.append(_Counted(f.signals, own, side >= flt["prominent_size"], side))

        signals: dict[str, float | None] = {}
        if outputs is not None:
            if len(outputs.get("focus", ())) > 3:
                signals["bokeh"] = float(outputs["focus"][3])
            if len(outputs.get("peak_logits", ())) > 1:
                signals["peak"] = 1 / (1 + math.exp(-float(outputs["peak_logits"][1])))
        if sharpness is not None:
            signals["sharpness"] = sharpness
        if counted is not None:
            prominent = [f for f in counted if f.prominent]
            total = sum(f.side for f in prominent)
            signals["faces_quality"] = sum(f.signals.get("quality", 0.0) * f.side for f in prominent) / total if prominent else None
        for t in self.photo:
            try:
                tags[t["id"]] = self.confidence(t["rule"], signals, tags, counted)
            except Unknown:
                pass
        return tags, face_tags
