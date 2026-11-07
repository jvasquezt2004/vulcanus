from __future__ import annotations

import numpy as np
from pydantic import BaseModel

from vulcanus_redact.model import Model
from vulcanus.models.emo import ngrams
from vulcanus.models.emo.skin import apply_skin_tone
from vulcanus.models.emo.tokenizer import SemTokenizer


class Suggestion(BaseModel):
    emoji: str
    confidence: float


class Emo(Model):
    """Emoji suggestions for a short task, calendar entry or message, in 23 languages.

        text -> hashed n-gram features + subword token ids -> graph -> probability per emoji

    Two views of the phrase feed the graph: a stream of hashed character n-grams (robust to
    typos and every script) and a sequence of subword tokens (for meaning).
    """

    repo_id = "desert-ant-labs/emo"
    patterns = ("emo.tflite", "emo_meta.json", "emo_tokenizer.bin")

    def setup(self) -> None:
        self.meta = self.assets.json("emo_meta.json")
        self.tokenizer = SemTokenizer(self.assets.path("emo_tokenizer.bin").read_bytes())
        self.runner = self.graph("emo.tflite")

    def suggest(self, text: str, *, limit: int = 3, skin_tone: str | None = None) -> list[Suggestion]:
        """Up to `limit` emoji for `text`, most likely first. `skin_tone` is one of light,
        medium_light, medium, medium_dark, dark. Blank text returns an empty list."""
        text = text.strip()
        if not text:
            return []
        probabilities = self._probabilities(text)
        top = np.argsort(-probabilities, kind="stable")[: max(limit, 0)]
        return [Suggestion(emoji=apply_skin_tone(self.meta["labels"][i], skin_tone), confidence=float(probabilities[i])) for i in top]

    def _probabilities(self, text: str) -> np.ndarray:
        meta = self.meta
        fmax, smax, hashes = meta["fmax"], meta["smax"], meta["n_hashes"]

        buckets, signs, importance = ngrams.encode(
            text, n_buckets=meta["n_buckets"], n_hashes=hashes, n_importance=meta["n_importance"], max_features=fmax
        )
        count = len(buckets)
        ngram_buckets = np.zeros((1, fmax, hashes), np.int32)
        ngram_signs = np.zeros((1, fmax, hashes), np.float32)
        ngram_importance = np.zeros((1, fmax), np.int32)
        ngram_buckets[0, :count], ngram_signs[0, :count], ngram_importance[0, :count] = buckets, signs, importance

        ids = self.tokenizer.encode(text)[:smax]
        sem_ids = np.full((1, smax), meta["sem_pad_index"], np.int32)
        sem_mask = np.zeros((1, smax), np.float32)
        if ids:
            sem_ids[0, : len(ids)] = ids
            sem_mask[0, : len(ids)] = 1
        else:
            sem_mask[0, 0] = 1  # keep one (padding) position so the pooling never sees an all-masked row

        out = self.runner(
            {
                "ngram_buckets": ngram_buckets,
                "ngram_signs": ngram_signs,
                "ngram_importance": ngram_importance,
                "ngram_count": [[max(count, 1)]],
                "sem_ids": sem_ids,
                "sem_mask": sem_mask,
            }
        )
        return out[self.runner.output_names[0]][0]
