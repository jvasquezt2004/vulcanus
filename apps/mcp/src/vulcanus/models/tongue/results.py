from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, computed_field

from vulcanus.models.tongue.scripts import Route


class Prediction(BaseModel):
    language: str
    probability: float


class Detection(BaseModel):
    normalized: str
    candidates: list[Prediction]
    reliability: Literal["confident", "likely", "tentative", "empty"]
    route: Route
    too_close_to_call: bool

    @computed_field
    @property
    def language(self) -> str | None:
        return self.candidates[0].language if self.candidates else None
