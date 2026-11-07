from __future__ import annotations

from pydantic import BaseModel


class Regions(BaseModel):
    """Decision scores in 0..1 (not calibrated probabilities), each the max over the crops."""

    nipples: float
    genitals: float
    buttocks: float
    nude: float
    sex_act: float


class Moderation(BaseModel):
    score: float
    nsfw: bool
    regions: Regions
