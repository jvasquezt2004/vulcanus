from __future__ import annotations

from typing import Any, Literal

import numpy as np
from pydantic import BaseModel

from vulcanus_redact.assets import Assets
from vulcanus_redact.model import Model
from vulcanus.models.gist.features import ngram_features, pool_embeddings
from vulcanus.models.gist.tokenizer import Tokenizer

Variant = Literal["multilingual", "english"]
_FILES = ("gist.tflite", "gist_tokenizer.bin", "gist_embedding.i8", "gist_embedding.json", "gist_config.json", "taxonomy.json")


class Topic(BaseModel):
    slug: str
    name: str
    score: float


class Gist(Model):
    """Topic tagging for short text: 36 topics, 101 languages.

        text -> subword tokens -> averaged embeddings   ┐
        text -> hashed word and character n-grams       ┴-> concat -> graph -> topic probabilities

    Only the small classifier head is a graph. The "semantic" half is a lookup in a static
    embedding table (the biggest file, 67 MB), the "lexical" half is hashing.

    `variant="english"` loads the English-only build: the same topics and head in 15 MB, but
    non-Latin text degrades to noise.
    """

    repo_id = "desert-ant-labs/gist"

    def __init__(self, assets: Assets, *, variant: Variant = "multilingual", **kwargs: Any):
        self.prefix = "en/" if variant == "english" else ""
        super().__init__(assets, **kwargs)

    @classmethod
    def files(cls, *, variant: Variant = "multilingual") -> list[str]:
        prefix = "en/" if variant == "english" else ""
        return [prefix + name for name in _FILES]

    def setup(self) -> None:
        path = self.prefix
        config = self.assets.json(path + "gist_config.json")
        self.slugs: list[str] = config["slugs"]
        self.ngram_dim: int = config["ngram_dim"]
        self.threshold: float = config["threshold"]
        self.names = {t["slug"]: t["name"] for t in self.assets.json(path + "taxonomy.json")["topics"]}
        self.embedding_meta = self.assets.json(path + "gist_embedding.json")
        self.embedding = np.fromfile(self.assets.path(path + "gist_embedding.i8"), dtype=np.int8).reshape(-1, self.embedding_meta["dim"])
        self.tokenizer = Tokenizer(self.assets.path(path + "gist_tokenizer.bin").read_bytes())
        self.runner = self.graph(path + "gist.tflite")

    def scores(self, text: str) -> dict[str, float]:
        """The probability of each of the 36 topics for `text`."""
        meta = self.embedding_meta
        semantic = pool_embeddings(self.tokenizer.encode(text), self.embedding, scale=meta["scale"], normalize=meta["normalize"])
        features = np.concatenate([semantic, ngram_features(text, self.ngram_dim)])
        out = self.runner({self.runner.input_names[0]: features[None]})
        probabilities = out[self.runner.output_names[0]][0]
        return {slug: float(probabilities[i]) for i, slug in enumerate(self.slugs)}

    def classify(self, text: str, *, top_k: int = 3, threshold: float | None = None) -> list[Topic]:
        """The best `top_k` topics, keeping those at or above `threshold` (the model's own by
        default). The best topic is always returned, so the list is never empty."""
        limit = self.threshold if threshold is None else threshold
        ranked = sorted(self.scores(text).items(), key=lambda item: (-item[1], item[0]))[:top_k]
        return [Topic(slug=slug, name=self.names.get(slug, slug), score=score) for i, (slug, score) in enumerate(ranked) if score >= limit or i == 0]
