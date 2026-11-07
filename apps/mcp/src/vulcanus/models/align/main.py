from __future__ import annotations

import math
import unicodedata
from dataclasses import dataclass
from typing import Sequence

import numpy as np
from pydantic import BaseModel

from vulcanus.core.audio import AudioInput, load_audio
from vulcanus_redact.model import Model
from vulcanus.models.align.calibrator import Calibrator
from vulcanus.models.align.frontend import Frontend, round_half_away

BATCH = 16  # both stage graphs take exactly 16 boundaries per call
CONTEXT = 16  # bytes of text kept on each side of a boundary
PAD_BYTE = 256
MAX_SECONDS = 1e7
NEGATIVE_TOLERANCE = 1.0


class WordTiming(BaseModel):
    text: str
    start: float
    end: float
    refined: bool = False


@dataclass
class _Stage:
    """What one stage predicts for one boundary: where in its window, and how sure it is."""

    position: float
    entropy: float
    deviation: float
    peak: float
    margin: float
    edge: float


class Align(Model):
    """Refines word timings: moves each word's start and end onto the audio's real boundary.

    Input is words with rough times (for example from a speech recognizer) and the audio.
    Every word contributes two boundaries (its start and its end), and each is corrected in
    three steps:

        coarse stage: finds the boundary within +-1.2 s of the rough time
        fine stage: re-centers on that estimate and looks again at +-0.4 s
        calibrator: a tree ensemble reads both stages' confidence and gives the final shift

    A boundary the stages disagree about is left alone, and so is a word whose corrected start
    would land after its corrected end; those come back with `refined=False`.
    """

    repo_id = "desert-ant-labs/align"
    patterns = ("align-coarse.tflite", "align-fine.tflite", "calibrator.bin", "mel_filters.bin", "refiner_config.json")

    def setup(self) -> None:
        self.config = self.assets.json("refiner_config.json")
        filters = np.frombuffer(self.assets.path("mel_filters.bin").read_bytes(), "<f4")
        self.frontend = Frontend(self.config, filters)
        self.calibrator = Calibrator(self.assets.path("calibrator.bin").read_bytes())
        self.coarse = self.graph("align-coarse.tflite")
        self.fine = self.graph("align-fine.tflite")

    def is_supported(self, language: str) -> bool:
        return _key(language) in self.config["languages"]

    def refine(self, words: Sequence[WordTiming], audio: AudioInput, *, language: str, sample_rate: int | None = None) -> list[WordTiming]:
        """Return `words` with boundaries corrected against `audio`. `language` is an ISO code
        ("es", "en-US"); words in an unsupported language are returned unchanged."""
        for i, word in enumerate(words):
            for name, t in (("start", word.start), ("end", word.end)):
                if not (math.isfinite(t) and -NEGATIVE_TOLERANCE <= t <= MAX_SECONDS):
                    raise ValueError(f"word {i} {name} is {t}, expected a time from {-NEGATIVE_TOLERANCE} to {MAX_SECONDS} seconds")
        samples = load_audio(audio, self.config["sample_rate"], source_rate=sample_rate)
        if len(samples) == 0:
            raise ValueError("the audio is empty")
        language_id = self.config["languages"].get(_key(language))
        if not words or language_id is None:
            return list(words)
        return self._cascade(words, self.frontend.log_mel(samples), language_id)

    def _cascade(self, words: Sequence[WordTiming], log_mel: np.ndarray, language_id: int) -> list[WordTiming]:
        cfg, frames, hop = self.config, log_mel.shape[1], self.config["hop_seconds"]
        coarse_center, fine_center = cfg["coarse_frames"] // 2, cfg["fine_frames"] // 2

        # two boundaries per word: its start (kind 0) and its end (kind 1), each with the text around it
        boundaries: list[tuple[int, list[int], int]] = []
        for i, word in enumerate(words):
            before = words[i - 1].text if i > 0 else ""
            after = words[i + 1].text if i + 1 < len(words) else ""
            boundaries.append((self.frontend.time_to_frame(word.start), _bytes(before, word.text), 0))
            boundaries.append((self.frontend.time_to_frame(word.end), _bytes(word.text, after), 1))

        coarse = self._stage(self.coarse, cfg["coarse_frames"], boundaries, [b[0] for b in boundaries], log_mel, language_id)
        fine_centers = [
            b[0] + round_half_away((p.position if math.isfinite(p.position) else coarse_center) - coarse_center)
            for b, p in zip(boundaries, coarse)
        ]
        fine = self._stage(self.fine, cfg["fine_frames"], boundaries, fine_centers, log_mel, language_id)

        corrections, usable = [], []
        for (frame, _, kind), c, f in zip(boundaries, coarse, fine):
            c_offset, f_offset = c.position - coarse_center, f.position - fine_center
            corrections.append(self.calibrator.correction(_features(c, f, c_offset * hop, f_offset * hop, language_id, kind)))
            # a boundary far beyond the audio only sees mirrored sound: confident but meaningless
            usable.append(
                math.isfinite(c_offset) and math.isfinite(f_offset)
                and abs(c_offset) < coarse_center - 2
                and frame - (coarse_center - 2) <= frames - 1
            )  # fmt: skip

        refined = list(words)
        for i, word in enumerate(words):
            start, end = word.start + corrections[2 * i], word.end + corrections[2 * i + 1]
            if usable[2 * i] and usable[2 * i + 1] and start < end:
                refined[i] = WordTiming(text=word.text, start=start, end=end, refined=True)
        return refined

    def _stage(self, runner, width: int, boundaries, centers: list[int], log_mel: np.ndarray, language_id: int) -> list[_Stage]:
        results: list[_Stage] = []
        for first in range(0, len(boundaries), BATCH):
            chunk = range(first, min(first + BATCH, len(boundaries)))
            # the graph has a fixed batch of 16; short batches are padded by repeating the last item
            padded = [chunk[min(i, len(chunk) - 1)] for i in range(BATCH)]
            logits = runner(
                {
                    "mel": np.stack([self.frontend.crop(log_mel, centers[j], width) for j in padded])[:, None],
                    "text_bytes": [boundaries[j][1] for j in padded],
                    "language_id": [language_id] * BATCH,
                    "boundary_kind": [boundaries[j][2] for j in padded],
                }
            )[runner.output_names[0]]
            results += [_summarize(logits[i]) for i in range(len(chunk))]
        return results


def _key(language: str) -> str:
    return language[:2].lower()


def _bytes(before: str, after: str) -> list[int]:
    """The 32 bytes the stages read at a boundary: up to 16 bytes of text before it, then up to 16
    after, padded with 256. Text is trimmed and NFC-normalized, and cut mid-character if need be."""
    out = [PAD_BYTE] * (2 * CONTEXT)
    left = unicodedata.normalize("NFC", before.strip()).encode()[-CONTEXT:]
    right = unicodedata.normalize("NFC", after.strip()).encode()[:CONTEXT]
    out[CONTEXT - len(left) : CONTEXT] = left
    out[CONTEXT : CONTEXT + len(right)] = right
    return out


def _summarize(logits: np.ndarray) -> _Stage:
    """Read a stage's per-frame scores as a distribution over where the boundary is."""
    width = len(logits)
    weights = np.exp(logits - logits.max()).astype(np.float64)
    p = weights / weights.sum()
    frames = np.arange(width)
    mean = float((p * frames).sum())
    ordered = np.sort(p)[::-1]
    entropy = -float(np.where(p > 0, p * np.log(np.where(p > 0, p, 1)), 0).sum())
    return _Stage(
        position=mean,
        entropy=entropy / math.log(width),
        deviation=math.sqrt(float((p * (frames - mean) ** 2).sum())) / width,
        peak=float(ordered[0]),
        margin=float(ordered[0] - ordered[1]),
        edge=float(p[:5].sum() + p[width - 5 :].sum()),
    )


def _features(c: _Stage, f: _Stage, c_shift: float, f_shift: float, language_id: int, kind: int) -> list[float]:
    """The 27 numbers the calibrator reads: both stages' shifts and confidences, the total shift
    in a few forms, the language (one-hot, 9 languages) and which side of the word it is."""
    total = c_shift + f_shift
    return [
        c_shift, c.entropy, c.deviation, c.peak, c.margin, c.edge,
        f_shift, f.entropy, f.deviation, f.peak, f.margin, f.edge,
        total, abs(c_shift), abs(f_shift), abs(total), c_shift * f_shift,
        *[1.0 if language == language_id else 0.0 for language in range(9)],
        float(kind),
    ]  # fmt: skip
