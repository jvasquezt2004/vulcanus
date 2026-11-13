"""The small embedding model the memory uses for meaning-based recall. Anything with `start()` and `embed(texts)` works in its place."""

import logging
import threading
from typing import Protocol

import numpy as np

log = logging.getLogger("vulcanus_mcp")
MODEL = "sentence-transformers/all-MiniLM-L6-v2"  # stored memories are embedded with it: changing it means embedding them again


class Embedder(Protocol):
    def start(self) -> None:
        """Begin loading in the background; must return at once."""

    def embed(self, texts: list[str]) -> np.ndarray | None:
        """One unit-length row per text, or None while the model is not ready (callers fall back to keywords)."""


class FastEmbedder:
    def __init__(self, model: str = MODEL):
        self.model_name = model
        self._model = None
        self._started = False
        self._lock = threading.Lock()

    def start(self) -> None:
        with self._lock:
            if self._started:
                return
            self._started = True
        threading.Thread(target=self._load, daemon=True).start()  # the first memory call must not wait for a model download

    def _load(self) -> None:
        try:
            from fastembed import TextEmbedding

            self._model = TextEmbedding(self.model_name)
        except Exception as e:  # noqa: BLE001 - offline, no disk...: the memory keeps working with keywords alone
            log.warning("memory embeddings unavailable (%s); recalling with keywords only", e)

    def embed(self, texts: list[str]) -> np.ndarray | None:
        model = self._model
        if model is None or not texts:
            return None
        vectors = np.array(list(model.embed(texts)), dtype=np.float32)
        norms = np.linalg.norm(vectors, axis=1, keepdims=True)
        return vectors / np.where(norms == 0, 1, norms)
