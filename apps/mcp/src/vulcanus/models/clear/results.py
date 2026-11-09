from __future__ import annotations

from pathlib import Path

import numpy as np
import numpy.typing as npt
import soundfile as sf
from pydantic import BaseModel, ConfigDict, Field


class Enhancement(BaseModel):
    """Cleaned-up speech: mono audio at `sample_rate` plus what the loudness stage measured."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    samples: npt.NDArray[np.float32] = Field(repr=False, exclude=True)
    sample_rate: int
    duration: float
    variant: str
    input_lufs: float | None  # loudness of the cleaned audio before mastering; None for silence or under 0.4 s of sound
    output_lufs: float | None  # loudness of what `samples` holds
    true_peak_dbfs: float | None  # None for digital silence

    def save(self, path: str | Path) -> Path:
        """Write the audio; the format follows the extension (WAV, FLAC, OGG). WAV and FLAC are 16-bit."""
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        sf.write(str(path), np.clip(self.samples, -1.0, 1.0), self.sample_rate, subtype="PCM_16" if path.suffix.lower() in (".wav", ".flac") else None)
        return path
