import logging
import math
import platform
import re
import sys
import threading

log = logging.getLogger("vulcanus_mcp")
RRF_K = 60
_EP_REGISTERED = False

# About 100 languages, because agents search with the user's own words. A 470 MB download, and up to 0.8 GB of memory once loaded.
MODEL = "intfloat/multilingual-e5-small"
_model = None
_model_lock = threading.Lock()


def _providers():
    """Run the search embedding model on the MLX GPU when this is an Apple Silicon Mac."""
    global _EP_REGISTERED
    if sys.platform != "darwin" or platform.machine() != "arm64":
        return None
    try:
        import onnxruntime_ep_mlx

        if not _EP_REGISTERED:
            onnxruntime_ep_mlx.register_execution_provider_library()
            _EP_REGISTERED = True
        return ["MLXExecutionProvider", "CPUExecutionProvider"]
    except Exception:  # optional extra, or an incompatible ORT: search still works on CPU
        return None


def model():
    """One model per process: the index is rebuilt whenever a server's tool list changes, the model is not reloaded."""
    global _model
    with _model_lock:
        if _model is None:
            # imported here: a server answers `initialize`, and a tool runs from the command line, without paying for it
            from fastembed import TextEmbedding
            from fastembed.common.model_description import ModelSource, PoolingType

            TextEmbedding.add_custom_model(model=MODEL, pooling=PoolingType.MEAN, normalization=True, sources=ModelSource(hf=MODEL),
                                           dim=384, model_file="onnx/model.onnx")
            _model = TextEmbedding(MODEL, providers=_providers())
        return _model


def tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9+]+", re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", text).lower())


def keywords(query: str) -> list[str]:
    """The words of a request worth matching literally. One- and two-letter words are left out: in any language they
    ("de", "la", "es", "is", "x") collide with the language codes and column names of the tool descriptions."""
    return [word for word in tokens(query) if len(word) > 2 or any(c.isdigit() for c in word)]


class BM25:
    """Pure-Python BM25 (Robertson/Sparck Jones), k1=1.5, b=0.75.

    The index is rebuilt whenever a server's tool list changes, so it is deliberately small and dependency-free."""

    def __init__(self, k1: float = 1.5, b: float = 0.75):
        self.k1 = k1
        self.b = b
        self.docs: list[list[str]] = []
        self.doc_len: list[int] = []
        self.avg_len = 0.0
        self.df: dict[str, int] = {}
        self.n = 0

    def index(self, tokenized_docs: list[list[str]]) -> None:
        self.docs = list(tokenized_docs)
        self.n = len(self.docs)
        self.doc_len = [len(doc) for doc in self.docs]
        self.avg_len = sum(self.doc_len) / self.n if self.n else 0.0
        self.df = {}
        for doc in self.docs:
            for term in set(doc):
                self.df[term] = self.df.get(term, 0) + 1

    def get_scores(self, query_words: list[str]) -> list[float]:
        scores = [0.0] * self.n
        for i, doc in enumerate(self.docs):
            tf: dict[str, int] = {}
            for term in doc:
                tf[term] = tf.get(term, 0) + 1
            score = 0.0
            for word in set(query_words):
                df = self.df.get(word, 0)
                if df == 0:
                    continue
                idf = math.log((self.n - df + 0.5) / (df + 0.5) + 1)
                f = tf.get(word, 0)
                score += idf * (f * (self.k1 + 1)) / (f + self.k1 * (1 - self.b + self.b * self.doc_len[i] / self.avg_len))
            scores[i] = score
        return scores


def ranks(scores: list[float]) -> list[int]:
    """The rank of each score, best first (0 = highest)."""
    r = [0] * len(scores)
    for rank, i in enumerate(sorted(range(len(scores)), key=lambda i: -scores[i])):
        r[i] = rank
    return r


class HybridSearch:
    """BM25 over the words plus a small embedding model over the meaning, fused by rank (RRF).

    `texts` is everything a tool says (name, description, parameters), for the words. `summaries` is what each tool does,
    for the meaning: parameter lists dilute it and do not fit in the model's input anyway."""

    def __init__(self, texts: list[str], use_embeddings: bool = True, summaries: list[str] | None = None):
        self.texts = texts
        self.summaries = summaries or texts
        self.bm25 = None
        if texts:
            self.bm25 = BM25()
            self.bm25.index([tokens(t) or ["_"] for t in texts])
        self.vectors = None
        self.use_embeddings = use_embeddings and bool(texts)
        self.warming = False
        self._lock = threading.Lock()

    def warm(self) -> None:
        """Load the model and embed the tools in the background, once. It starts when an agent lists the tools or searches,
        not with the server: the gateway must answer `initialize` at once, and a server behind another gateway is never searched."""
        with self._lock:
            if not self.use_embeddings or self.warming:
                return
            self.warming = True
        threading.Thread(target=self._load, daemon=True).start()

    def _load(self):
        try:
            import numpy as np

            self.vectors = np.array(list(model().embed([f"passage: {summary}" for summary in self.summaries])))
        except Exception as e:  # noqa: BLE001 - offline, no disk...: keep working with BM25 alone
            log.warning("embeddings unavailable (%s); searching with BM25 only", e)

    def search(self, query: str, k: int = 5) -> list[tuple[int, float]]:
        """[(index, score)] best first; empty when nothing matches."""
        if self.bm25 is None:
            return []
        self.warm()
        words = keywords(query)
        lists = [self.bm25.get_scores(words) if words else [0.0] * len(self.texts)]
        if self.vectors is not None:
            import numpy as np

            lists.append(self.vectors @ next(iter(model().embed([f"query: {query}"]))))
        fused = [0.0] * len(self.texts)
        for j, s in enumerate(lists):
            r = ranks(s)
            for i in range(len(s)):
                if (s[i] > 0) or (j > 0):  # BM25 only votes for texts it matched
                    fused[i] += 1.0 / (RRF_K + r[i] + 1)
        return [(i, fused[i]) for i in sorted(range(len(fused)), key=lambda i: -fused[i])[:k] if fused[i] > 0]
