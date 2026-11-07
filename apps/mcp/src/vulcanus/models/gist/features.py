from __future__ import annotations

import re
import zlib

import numpy as np
import numpy.typing as npt

Vector = npt.NDArray[np.float32]


def pool_embeddings(ids: list[int], rows: npt.NDArray[np.int8], *, scale: float, normalize: bool) -> Vector:
    """The semantic stream: average the (dequantized) embedding rows of the tokens, then L2-normalize.

    `rows` is the static embedding table, one int8 row per token id. Ids outside it are skipped.
    """
    valid = [i for i in ids if 0 <= i < len(rows)]
    if not valid:
        return np.zeros(rows.shape[1], dtype=np.float32)
    pooled = (rows[valid].astype(np.float32) * np.float32(scale)).sum(axis=0) / len(valid)
    if normalize:
        norm = np.linalg.norm(pooled)
        if norm > 0:
            pooled = pooled / norm
    return pooled.astype(np.float32)


_WORDS = re.compile(r"[a-z0-9']+")


def ngram_features(text: str, dim: int) -> Vector:
    """The lexical stream: hashed word and character n-grams, L2-normalized.

    Lowercase, keep ASCII runs of [a-z0-9'] as words (everything else separates them), then
    count word unigrams, word bigrams and character 3/4/5-grams inside "^word$", each hashed
    with CRC-32 into one of `dim` slots.
    """
    words = _WORDS.findall(text.lower())
    grams = list(words)
    grams += [f"{a}_{b}" for a, b in zip(words, words[1:])]
    for word in words:
        marked = f"^{word}$"
        grams += [marked[i : i + n] for n in (3, 4, 5) if len(marked) >= n for i in range(len(marked) - n + 1)]
    vector = np.zeros(dim, dtype=np.float32)
    for gram in grams:
        vector[zlib.crc32(gram.encode("utf-8")) % dim] += 1
    norm = np.linalg.norm(vector)
    return vector / norm if norm > 0 else vector
