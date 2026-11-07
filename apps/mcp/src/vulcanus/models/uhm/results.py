from __future__ import annotations

from pydantic import BaseModel


class Filler(BaseModel):
    start: float
    end: float
    confidence: float


class Detection(BaseModel):
    fillers: list[Filler]
    duration: float
