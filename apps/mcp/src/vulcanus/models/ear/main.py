from __future__ import annotations

from collections import defaultdict

import numpy as np

from vulcanus.core.audio import AudioInput, load_audio
from vulcanus_redact.model import Model
from vulcanus.models.ear.frontend import log_mel, read_filterbank, window_offsets
from vulcanus.models.ear.results import Candidate, Detection

DEFAULT_WINDOWS = 3

# codes the model emits that differ from the ones callers expect
ALIASES = {"tl": "fil", "nb": "no", "yue": "zh"}


class Ear(Model):
    """Spoken language identification: names the language of a recording.

        audio -> pick the most speech-like 30 s windows -> log-mel -> graph -> softmax
              -> average the windows -> merge aliased codes -> rank

    The graph takes a [1, 80, 3000] log-mel matrix and returns logits for 103 languages.
    """

    repo_id = "desert-ant-labs/ear"
    patterns = ("ear.tflite", "ear_meta.json", "languages.json", "mel_filters.f32")

    def setup(self) -> None:
        self.meta = self.assets.json("ear_meta.json")
        self.languages: list[str] = self.assets.json("languages.json")
        self.filters = read_filterbank(self.assets.path("mel_filters.f32").read_bytes())
        self.sample_rate: int = self.meta["audio"]["sample_rate"]
        self.runner = self.graph("ear.tflite")

    def identify(self, audio: AudioInput, *, sample_rate: int | None = None, windows: int = DEFAULT_WINDOWS) -> Detection:
        """Name the language of `audio`, listening to up to `windows` thirty-second windows.

        Windows are spread across the recording and chosen for sounding like speech, because
        the opening of a file is often titles and music. Their probabilities are averaged, not
        counted as votes, so several unsure but right windows outweigh one confident wrong one.
        """
        samples = load_audio(audio, self.sample_rate, source_rate=sample_rate)
        if len(samples) == 0:
            raise ValueError("no samples to listen to")
        if windows < 1:
            raise ValueError("windows must be at least 1")

        frontend = self.meta["frontend"]
        size = frontend["frames"] * frontend["hop_length"]
        offsets = window_offsets(samples, count=windows, window=size, hop=frontend["hop_length"], sample_rate=self.sample_rate)
        totals = np.zeros(len(self.languages))
        for offset in offsets:
            features = log_mel(samples[offset : offset + size], self.filters, frontend)
            logits = self.runner({self.runner.input_names[0]: features[None]})[self.runner.output_names[0]][0]
            probs = np.exp((logits - logits.max()).astype(np.float64))
            totals += probs / probs.sum()
        totals /= len(offsets)

        mass: dict[str, float] = defaultdict(float)
        for code, probability in zip(self.languages, totals):
            mass[ALIASES.get(code, code)] += float(probability)
        ranked = sorted(mass.items(), key=lambda item: (-item[1], item[0]))[:5]
        return Detection(candidates=[Candidate(language=code, probability=p) for code, p in ranked], windows=len(offsets))
