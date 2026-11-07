from __future__ import annotations

from pydantic import BaseModel, computed_field

# The detector confuses these with each other confidently, not uncertainly, so a margin
# test cannot catch it. About 40% of Norwegian clips are read as Swedish.
CONFUSABLE = {"no", "sv", "da"}
RELIABLE_MARGIN = 0.25


class Candidate(BaseModel):
    language: str
    probability: float


class Detection(BaseModel):
    candidates: list[Candidate]
    windows: int

    @computed_field
    @property
    def language(self) -> str | None:
        return self.candidates[0].language if self.candidates else None

    @computed_field
    @property
    def confidence(self) -> float:
        return self.candidates[0].probability if self.candidates else 0.0

    @computed_field
    @property
    def reliable(self) -> bool:
        """Whether the answer is worth routing work on.

        False when the top two candidates are within 0.25 of each other (on 162 recordings,
        answers above that margin were 98.5% correct), and false for Norwegian, Swedish and
        Danish, which are confused confidently.
        """
        if not self.candidates or self.candidates[0].language in CONFUSABLE:
            return False
        runner_up = self.candidates[1].probability if len(self.candidates) > 1 else 0.0
        return self.candidates[0].probability - runner_up >= RELIABLE_MARGIN
