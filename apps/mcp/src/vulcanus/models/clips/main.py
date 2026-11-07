from __future__ import annotations

from typing import Sequence

import numpy as np

from vulcanus_redact.model import Model
from vulcanus.models.clips import pipeline
from vulcanus.models.clips.pipeline import Clip
from vulcanus.models.clips.tokenizer import Tokenizer

BATCH = 16  # both graphs take exactly 16 rows per call
SENTENCE_TOKENS = 64  # the selector reads at most this many tokens of each sentence
DEFAULT_LIMIT = 10


class Clips(Model):
    """Finds the moments in a transcript worth cutting into short videos.

        sentences -> selector (saliency per sentence) -> candidate spans around the most
        salient sentences -> scorer (one score per span) -> best non-overlapping set

    The selector reads each sentence with five hand-made discourse features (position, hook and
    payoff cues, question mark, digits). The scorer reads a whole candidate span. Everything
    between the two graphs is plain code in `pipeline.py`.

    The model is two 283 MB int8 LiteRT files. Their authors note that no clip has been read
    from these artifacts to judge quality; only the Core ML build has been evaluated.
    """

    repo_id = "desert-ant-labs/clips"
    patterns = ("clips-selector.tflite", "clips-scorer.tflite", "clip_tokenizer.bin")

    def setup(self) -> None:
        self.tokenizer = Tokenizer(self.assets.path("clip_tokenizer.bin").read_bytes())
        self.selector = self.graph("clips-selector.tflite")
        self.scorer = self.graph("clips-scorer.tflite")

    def clips(self, transcript: Sequence[str], *, limit: int | None = DEFAULT_LIMIT) -> list[Clip]:
        """The best non-overlapping moments, best first. `transcript` is one sentence per element,
        in spoken order; under three sentences there is nothing to clip. `limit=None` sets the
        limit from the video's estimated duration. A smaller limit also means fewer scorer runs."""
        if len(transcript) < pipeline.MIN_SENTENCES:
            return []
        saliency = self._saliency(transcript)
        candidates = pipeline.enumerate_candidates(len(transcript), saliency, pipeline.budget(transcript, limit))
        if not candidates:
            return []
        scores = self._score([" ".join(transcript[i] for i in span) for span in candidates])
        return pipeline.rank(candidates, scores, transcript, limit)

    def _saliency(self, sentences: Sequence[str]) -> list[float]:
        names = self.selector.input_names
        width = int(self.selector.input_shapes[names[0]][1])  # type: ignore[arg-type]
        saliency: list[float] = []
        for start in range(0, len(sentences), BATCH):
            chunk = sentences[start : start + BATCH]
            ids, mask = self._rows(chunk, width, cut=SENTENCE_TOKENS)
            disc = np.zeros((BATCH, 5), np.float32)
            for row, sentence in enumerate(chunk):
                disc[row] = pipeline.discourse_features(sentence, (start + row) / max(len(sentences), 1))
            # outputs are (saliency, start_p, end_p); only the first is used here
            out = self.selector({names[0]: ids, names[1]: mask, names[2]: disc}, self.selector.output_names[:1])
            saliency += [float(v) for v in out[self.selector.output_names[0]][: len(chunk)]]
        return saliency

    def _score(self, texts: Sequence[str]) -> list[float]:
        names = self.scorer.input_names
        width = int(self.scorer.input_shapes[names[0]][1])  # type: ignore[arg-type]
        scores: list[float] = []
        for start in range(0, len(texts), BATCH):
            chunk = texts[start : start + BATCH]
            ids, mask = self._rows(chunk, width, cut=width)
            out = self.scorer({names[0]: ids, names[1]: mask})
            scores += [float(v) for v in out[self.scorer.output_names[0]][: len(chunk)]]
        return scores

    def _rows(self, texts: Sequence[str], width: int, *, cut: int) -> tuple[np.ndarray, np.ndarray]:
        """Token ids and mask for up to 16 texts; unused rows and the padding are zeros."""
        ids = np.zeros((BATCH, width), np.int32)
        mask = np.zeros((BATCH, width), np.int32)
        for row, text in enumerate(texts):
            tokens = self.tokenizer.encode(text, min(cut, width))
            ids[row, : len(tokens)] = tokens
            mask[row, : len(tokens)] = 1
        return ids, mask
