from __future__ import annotations

from pydantic import BaseModel


class Head(BaseModel):
    label: str
    score: float
    flagged: bool


class Toxicity(BaseModel):
    flagged: bool
    content: list[Head]
    targets: list[Head]
    language: str | None
