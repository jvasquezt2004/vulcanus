from __future__ import annotations

from collections import defaultdict
from typing import Iterable

from pydantic import BaseModel, computed_field

from vulcanus.models.who.voices import LabelledTurn


class Turn(BaseModel):
    speaker: int  # 0, 1, 2...: numbered in order of first appearance
    start: float  # seconds from the start of the recording
    end: float

    @computed_field
    @property
    def duration(self) -> float:
        return self.end - self.start


class Diarization(BaseModel):
    """Who spoke when. Turns of different speakers may overlap (both are speaking)."""

    turns: list[Turn]
    duration: float

    @computed_field
    @property
    def speaker_count(self) -> int:
        return len({t.speaker for t in self.turns})

    @classmethod
    def from_labelled(cls, labelled: Iterable[LabelledTurn], duration: float) -> "Diarization":
        """Number the speakers in order of first appearance and sort the turns by start time."""
        numbered: dict[int, int] = {}
        turns = []
        for t in sorted(labelled, key=lambda t: (t.start, t.label)):
            turns.append(Turn(speaker=numbered.setdefault(t.label, len(numbered)), start=t.start, end=t.end))
        return cls(turns=turns, duration=duration)

    def turns_of(self, speaker: int) -> list[Turn]:
        return [t for t in self.turns if t.speaker == speaker]

    def speakers(self, minimum_share: float = 0.0) -> list[int]:
        """The speakers whose speech adds up to at least `minimum_share` of the recording."""
        total: dict[int, float] = defaultdict(float)
        for t in self.turns:
            total[t.speaker] += t.duration
        return [s for s in range(self.speaker_count) if total[s] >= minimum_share * self.duration]

    def keeping_speakers(self, minimum_share: float) -> "Diarization":
        """Without the speakers under `minimum_share` of the recording; the rest are renumbered."""
        kept = set(self.speakers(minimum_share))
        if len(kept) == self.speaker_count:
            return self
        return self.from_labelled((LabelledTurn(t.start, t.end, t.speaker) for t in self.turns if t.speaker in kept), self.duration)
