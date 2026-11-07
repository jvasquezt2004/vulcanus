from __future__ import annotations

from pydantic import BaseModel


class Word(BaseModel):
    text: str
    start: float
    end: float


class Transcript(BaseModel):
    text: str
    words: list[Word]
    duration: float
    realtime_factor: float
