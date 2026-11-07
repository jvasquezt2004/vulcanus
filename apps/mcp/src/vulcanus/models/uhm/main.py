from __future__ import annotations

import numpy as np
import numpy.typing as npt

from vulcanus.core.audio import AudioInput, load_audio
from vulcanus_redact.model import Model
from vulcanus.models.uhm.results import Detection, Filler

SAMPLE_RATE = 16_000
WINDOW_SECONDS = 30.0  # the graph's fixed input length
HOP_SECONDS = 25.0  # a new window starts this often, so neighbours overlap by 5 s
FRAME_SAMPLES = 320  # one graph output row covers 320 samples = 20 ms
MERGE_GAP = 0.10  # runs closer than this (seconds) become one span
MIN_DURATION = 0.12  # spans shorter than this (seconds) are dropped

# score a frame needs to count as a filler; lower finds more fillers but more false alarms
BIAS = {"recall": 0.50, "balanced": 0.65, "precision": 0.75}

Samples = npt.NDArray[np.float32]
Scores = npt.NDArray[np.float32]


def windows(n_samples: int) -> list[tuple[int, int]]:
    """Return the (start, end) sample range of each window over `n_samples` of audio.

    TODO: windows are WINDOW_SECONDS long and a new one starts every HOP_SECONDS.
    Stop as soon as a window reaches the end of the audio, even if it is shorter than
    a full window. Empty audio has no windows. Convert seconds to samples with
    SAMPLE_RATE. See tests/test_uhm.py for the expected values.
    """
    size = int(WINDOW_SECONDS * SAMPLE_RATE)
    hop = int(HOP_SECONDS * SAMPLE_RATE)
    result = []
    start = 0

    while start < n_samples:
        end = min(n_samples, start + size)
        result.append((start, end))
        if end == n_samples:
            break
        start += hop

    return result


def normalize(window: Samples, length: int) -> Samples:
    """Standardize a window and pad it with zeros to exactly `length` samples.

    The model was trained on windows with mean 0 and standard deviation 1, so the mean is
    subtracted and the std divided out (ddof=1, plus 1e-7 so a silent window doesn't divide by
    zero). Both are computed over the real samples only; the padding stays exactly zero.
    """
    std = window.std(ddof=1) if len(window) > 1 else 0.0
    out = np.zeros(length, dtype=np.float32)
    out[: len(window)] = (window - window.mean()) / (std + 1e-7)
    return out


def group_spans(
    scores: Scores,
    *,
    threshold: float,
    min_duration: float = MIN_DURATION,
    merge_gap: float = MERGE_GAP,
) -> list[Filler]:
    """Turn one filler score per 20 ms frame into time spans.

    A frame is "on" when its score >= threshold, and consecutive "on" frames form a run. A run starts
    at first_frame * 0.02 s and ends at (last_frame + 1) * 0.02 s; its confidence is the mean score of
    its frames. A run that begins within `merge_gap` seconds of the previous span joins it (the span's
    end moves, and its confidence is the larger of the two). Runs shorter than `min_duration` are dropped.
    """
    frame_seconds = FRAME_SAMPLES / SAMPLE_RATE
    spans: list[Filler] = []
    i = 0
    while i < len(scores):
        if scores[i] < threshold:
            i += 1
            continue
        j = i
        while j < len(scores) and scores[j] >= threshold:
            j += 1
        start, end, confidence = i * frame_seconds, j * frame_seconds, float(scores[i:j].mean())
        if spans and start - spans[-1].end <= merge_gap:
            previous = spans[-1]
            spans[-1] = Filler(start=previous.start, end=end, confidence=max(previous.confidence, confidence))
        elif end - start >= min_duration:
            spans.append(Filler(start=start, end=end, confidence=confidence))
        i = j
    return spans


class Uhm(Model):
    """Filler-word detector: finds every "uh", "um" and "hmm" in a recording.

    The audio goes through windows, a single ONNX graph, and span grouping:

        audio -> windows -> normalize -> graph -> filler score per 20 ms frame
              -> average the overlaps -> threshold -> merge into spans

    The graph maps a 30 s window [1, 480000] to class probabilities [1, 1499, 6]
    (not_filler, uh, um, hmm, and, other), one row per frame.
    """

    repo_id = "desert-ant-labs/uhm"
    patterns = ("uhm-web-fp16.onnx",)

    def setup(self) -> None:
        self.runner = self.graph("uhm-web-fp16.onnx")

    def detect(self, audio: AudioInput, *, sample_rate: int | None = None, bias: str = "balanced") -> Detection:
        """Find filler spans. `bias` is "recall", "balanced" or "precision"."""
        samples = load_audio(audio, SAMPLE_RATE, source_rate=sample_rate)
        scores = self._frame_scores(samples)
        fillers = group_spans(scores, threshold=BIAS[bias])
        return Detection(fillers=fillers, duration=len(samples) / SAMPLE_RATE)

    def _run(self, window: Samples) -> Scores:
        """Run the graph on one window and return one filler score per frame.

        The window is normalized to the graph's fixed length and sent as a batch of one. The "probs"
        output is [1, 1499, 6], a softmax over the six classes for each frame. A frame's filler score
        is 1 - P(not_filler), and not_filler is class 0.
        """
        x = normalize(window, int(WINDOW_SECONDS * SAMPLE_RATE))
        probs = self.runner({"audio": x[None]})["probs"][0]
        return (1 - probs[:, 0]).astype(np.float32)

    def _frame_scores(self, samples: Samples) -> Scores:
        """One filler score per 20 ms frame of the whole recording.

        There are ceil(len(samples) / FRAME_SAMPLES) frames. Each window's scores are added into a running
        sum (its first frame is start // FRAME_SAMPLES, and only ceil((end - start) / FRAME_SAMPLES) of
        its rows hold real audio; the rest is padding), and a frame covered by two overlapping windows is
        the average of the two.
        """
        total = -(-len(samples) // FRAME_SAMPLES)
        sums = np.zeros(total, np.float32)
        counts = np.zeros(total, np.float32)
        for start, end in windows(len(samples)):
            scores = self._run(samples[start:end])
            first = start // FRAME_SAMPLES
            usable = min(-(-(end - start) // FRAME_SAMPLES), len(scores), total - first)
            sums[first : first + usable] += scores[:usable]
            counts[first : first + usable] += 1
        return np.divide(sums, counts, out=np.zeros(total, np.float32), where=counts > 0)
