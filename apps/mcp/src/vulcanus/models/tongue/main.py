from __future__ import annotations

from typing import Literal

import numpy as np

from vulcanus_redact.model import Model
from vulcanus.models.tongue.hashing import buckets
from vulcanus.models.tongue.normalize import normalize
from vulcanus.models.tongue.results import Detection, Prediction
from vulcanus.models.tongue.scripts import route

REPO_ID = "desert-ant-labs/tongue"


class Tongue(Model):
    """Language identification for short text, in 59 languages.

        text -> normalize -> script router -> (hash n-grams -> embeddings -> scores -> softmax)

    Script settles many cases on its own (Thai text is Thai). When it can't, the text is
    split into hashed character n-grams, each n-gram's bucket picks a row of an embedding
    table, the rows are summed, and one linear layer turns the sum into a score per
    language. A softmax over only the languages the script allows gives the probabilities.

    The model is tiny (2 MB), so there is no inference runtime: `tongue_int8.bin` holds an
    int8 embedding table, then the float32 linear weights and bias, all little-endian.
    """

    repo_id = REPO_ID
    patterns = ("tongue_int8.bin", "tongue_meta.json")

    def setup(self) -> None:
        self.meta = self.assets.json("tongue_meta.json")
        self.labels: list[str] = self.meta["labels"]
        buckets_, dim, languages = self.meta["num_buckets"], self.meta["dim"], len(self.labels)
        raw = self.assets.path("tongue_int8.bin").read_bytes()
        expected = buckets_ * dim + (languages * dim + languages) * 4
        if len(raw) != expected:
            raise ValueError(f"tongue_int8.bin is {len(raw)} bytes, expected {expected} for this metadata")
        self.embedding = np.frombuffer(raw, np.int8, buckets_ * dim).reshape(buckets_, dim)
        offset = buckets_ * dim
        self.weight = np.frombuffer(raw, "<f4", languages * dim, offset).reshape(languages, dim)
        self.bias = np.frombuffer(raw, "<f4", languages, offset + languages * dim * 4)

    def detect(self, text: str, *, top_k: int = 3) -> Detection:
        """Identify the language of a short text; `top_k` candidates, best first."""
        normalized = normalize(text)
        verdict = route(normalized, self.meta["script_decisive"], self.meta["script_narrowing"])
        if not normalized:
            return Detection(normalized=normalized, candidates=[], reliability="empty", route=verdict, too_close_to_call=False)

        if verdict.verdict == "decisive":
            # nothing to guess: one language uses this script
            candidates = [Prediction(language=verdict.candidates[0], probability=1.0)]
            return Detection(normalized=normalized, candidates=candidates, reliability="confident", route=verdict, too_close_to_call=False)

        allowed = verdict.candidates if verdict.verdict == "narrowing" else self.meta["latin_labels"]
        # always rank the runner-up: the gap between the top two feeds reliability
        ranked = self._rank(normalized, [label for label in self.labels if label in allowed], max(top_k, 2))
        if not ranked:
            return Detection(normalized=normalized, candidates=[], reliability="empty", route=verdict, too_close_to_call=False)

        margin = ranked[0].probability - ranked[1].probability if len(ranked) > 1 else ranked[0].probability
        return Detection(
            normalized=normalized,
            candidates=ranked[:top_k],
            reliability=self._reliability(normalized, margin),
            route=verdict,
            too_close_to_call=len(ranked) > 1 and margin < 0.12,
        )

    def _rank(self, normalized: str, allowed: list[str], top_k: int) -> list[Prediction]:
        """Score the text and softmax over the `allowed` languages only."""
        keep = [self.labels.index(label) for label in allowed]
        if not keep:
            return []
        counts = buckets(normalized, self.meta["num_buckets"], self.meta["ngram_orders"])
        ids = np.array(sorted(counts))
        weights = np.array([counts[i] for i in ids], dtype=np.float32) * np.float32(self.meta["embed_scale"])
        pooled = (self.embedding[ids].astype(np.float32) * weights[:, None]).sum(axis=0)
        logits = self.weight[keep] @ pooled + self.bias[keep]
        picked = logits.astype(np.float64)
        probs = np.exp(picked - picked.max())
        probs /= probs.sum()
        order = np.argsort(-probs, kind="stable")[:top_k]
        return [Prediction(language=allowed[i], probability=float(probs[i])) for i in order]

    @staticmethod
    def _reliability(normalized: str, margin: float) -> Literal["confident", "likely", "tentative"]:
        """Judged on evidence (length and lead over the runner-up), not on raw confidence,
        which is far too high for very short text."""
        if len(normalized) >= 18 and margin >= 0.30:
            return "confident"
        if len(normalized) >= 12 and margin >= 0.20:
            return "likely"
        return "tentative"
