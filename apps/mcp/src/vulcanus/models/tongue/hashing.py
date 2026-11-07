from __future__ import annotations

from collections import Counter
from typing import Sequence

OFFSET_BASIS = 0x811C9DC5
PRIME = 0x01000193
NGRAM_ORDERS = (1, 2, 3, 4, 5)


def fnv1a(text: str) -> int:
    """32-bit FNV-1a over Unicode code points (not UTF-8 bytes)."""
    h = OFFSET_BASIS
    for char in text:
        h = ((h ^ ord(char)) * PRIME) & 0xFFFFFFFF
    return h


def buckets(text: str, num_buckets: int, orders: Sequence[int] = NGRAM_ORDERS) -> Counter[int]:
    """Count the hashed character n-grams of already-normalized text.

    Each word is wrapped in ^ and $ so that word starts and ends stay distinguishable from
    the inside of a word (Portuguese "ão$", Italian "^gli"). There is no vocabulary: the
    bucket of an n-gram is just its hash modulo `num_buckets`.
    """
    counts: Counter[int] = Counter()
    for word in text.split(" "):
        if not word:
            continue
        marked = f"^{word}$"
        for order in orders:
            for start in range(len(marked) - order + 1):
                counts[fnv1a(marked[start : start + order]) % num_buckets] += 1
    return counts
