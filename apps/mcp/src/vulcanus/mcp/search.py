import logging
import re
import threading

import bm25s
import numpy as np
from fastembed import TextEmbedding

log = logging.getLogger("vulcanus_mcp")
RRF_K = 60


def tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9+]+", re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", text).lower())


def ranks(scores) -> np.ndarray:
    r = np.empty(len(scores), dtype=int)
    r[np.argsort(-np.asarray(scores))] = np.arange(len(scores))
    return r


class HybridSearch:
    """BM25 over the words plus a small embedding model over the meaning, fused by rank (RRF)."""

    def __init__(self, texts: list[str], use_embeddings: bool = True):
        self.texts = texts
        self.bm25 = None
        if texts:
            self.bm25 = bm25s.BM25()
            self.bm25.index([tokens(t) or ["_"] for t in texts], show_progress=False)
        self.model = self.vectors = None
        if use_embeddings and texts:
            threading.Thread(target=self._load, daemon=True).start()  # the gateway must answer `initialize` at once

    def _load(self):
        try:
            model = TextEmbedding("sentence-transformers/all-MiniLM-L6-v2")
            self.vectors, self.model = np.array(list(model.embed(self.texts))), model
        except Exception as e:  # noqa: BLE001 - offline, no disk...: keep working with BM25 alone
            log.warning("embeddings unavailable (%s); searching with BM25 only", e)

    def search(self, query: str, k: int = 5) -> list[tuple[int, float]]:
        """[(index, score)] best first; empty when nothing matches."""
        if self.bm25 is None:
            return []
        words = tokens(query)
        lists = [self.bm25.get_scores(words) if words else np.zeros(len(self.texts))]
        if self.model is not None and self.vectors is not None:
            lists.append(self.vectors @ next(iter(self.model.embed([query]))))
        fused = np.sum([1.0 / (RRF_K + ranks(s) + 1) * ((s > 0) | (j > 0)) for j, s in enumerate(lists)], axis=0)  # BM25 only votes for texts it matched
        return [(int(i), float(fused[i])) for i in np.argsort(-fused)[:k] if fused[i] > 0]
