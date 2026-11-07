from __future__ import annotations

import unicodedata

import numpy as np
import numpy.typing as npt

_MASK = 0xFFFFFFFFFFFFFFFF
_BUCKET_SEEDS = (0x9E3779B97F4A7C15, 0xC2B2AE3D27D4EB4F, 0x165667B19E3779F9, 0x27D4EB2F165667C5, 0x85EBCA77C2B2AE63)
_IMPORTANCE_SEED = 0xFF51AFD7ED558CCD

# n-gram sizes per script family: alphabetic words, CJK, Korean jamo, Southeast Asian, Indic clusters
_ALPHA, _CJK, _JAMO, _SEA, _INDIC = (3, 5), (1, 2), (2, 4), (2, 4), (1, 3)


def fnv64(text: str, seed: int) -> int:
    h = 0xCBF29CE484222325 ^ seed
    for byte in text.encode("utf-8"):
        h = ((h ^ byte) * 0x100000001B3) & _MASK
    return h


def encode(
    text: str, *, n_buckets: int, n_hashes: int, n_importance: int, max_features: int
) -> tuple[npt.NDArray[np.int32], npt.NDArray[np.float32], npt.NDArray[np.int32]]:
    """Hash a phrase's n-gram features.

    Returns, per feature, `n_hashes` bucket ids, `n_hashes` signs (+1/-1, taken from the top
    bit of each hash) and one importance id. Several hashes per feature, with random signs,
    let collisions cancel out on average instead of piling up.
    """
    features = _features(text)[:max_features]
    buckets = np.zeros((len(features), n_hashes), dtype=np.int32)
    signs = np.zeros((len(features), n_hashes), dtype=np.float32)
    importance = np.zeros(len(features), dtype=np.int32)
    for i, feature in enumerate(features):
        for k in range(n_hashes):
            h = fnv64(feature, _BUCKET_SEEDS[k])
            buckets[i, k] = h % n_buckets
            signs[i, k] = 1.0 if (h >> 63) & 1 else -1.0
        importance[i] = fnv64(feature, _IMPORTANCE_SEED) % n_importance
    return buckets, signs, importance


def _features(text: str) -> list[str]:
    out: list[str] = []
    for run in _runs(unicodedata.normalize("NFKC", text).lower()):
        if any(_is_sea(c) for c in run):
            out += _grams(run, *_SEA, "s:")
        elif any(_is_indic(c) for c in run):
            clusters = _clusters(run)
            out.append("a:" + run)
            out += _cluster_grams(clusters, 1, 1, "k:")
            out += _cluster_grams([["<"]] + clusters + [[">"]], 2, _INDIC[1], "k:")
        elif any(_is_cjk(c) for c in run):
            for c in run:
                if _is_hangul(c):
                    out += _grams(_jamo(c), *_JAMO, "j:")
            out += _grams(run, *_CJK, "c:")
        else:
            out.append("w:" + run)
            out += _grams("<" + run + ">", *_ALPHA, "g:")
    return out or ["w:\x00"]


def _runs(text: str) -> list[str]:
    """Maximal stretches of letters, marks and numbers; everything else separates them."""
    runs, current = [], []
    for char in " ".join(text.split()):
        if unicodedata.category(char) in _WORD:
            current.append(char)
        elif current:
            runs.append("".join(current))
            current = []
    if current:
        runs.append("".join(current))
    return runs


_WORD = {"Lu", "Ll", "Lt", "Lm", "Lo", "Mn", "Mc", "Me", "Nd", "Nl", "No"}


def _grams(chars: str, low: int, high: int, tag: str) -> list[str]:
    return [tag + chars[i : i + n] for n in range(low, high + 1) if len(chars) >= n for i in range(len(chars) - n + 1)]


def _cluster_grams(clusters: list[list[str]], low: int, high: int, tag: str) -> list[str]:
    return [
        tag + "".join("".join(c) for c in clusters[i : i + n])
        for n in range(low, high + 1)
        if len(clusters) >= n
        for i in range(len(clusters) - n + 1)
    ]


def _clusters(run: str) -> list[list[str]]:
    """Split an Indic word into syllable-like clusters: a base letter plus its marks and viramas."""
    out: list[list[str]] = []
    for char in run:
        if not out:
            out.append([char])
            continue
        previous = ord(out[-1][-1])
        virama = 0x900 <= previous <= 0xDFF and (previous & 0xFF) in (0x4D, 0xCD)
        if _is_mark(char) or virama:
            out[-1].append(char)
        else:
            out.append([char])
    return out


def _jamo(char: str) -> str:
    s = ord(char) - 0xAC00
    jamo = chr(0x1100 + s // 588) + chr(0x1161 + (s % 588) // 28)
    return jamo + chr(0x11A7 + s % 28) if s % 28 else jamo


def _is_mark(char: str) -> bool:
    return unicodedata.combining(char) != 0 or unicodedata.category(char) in ("Mn", "Mc", "Me")


def _is_hangul(char: str) -> bool:
    return 0xAC00 <= ord(char) <= 0xD7A3


def _is_cjk(char: str) -> bool:
    v = ord(char)
    return (
        0x4E00 <= v <= 0x9FFF or 0x3400 <= v <= 0x4DBF or 0x20000 <= v <= 0x2A6DF or 0xF900 <= v <= 0xFAFF
        or 0x3040 <= v <= 0x30FF or 0x31F0 <= v <= 0x31FF or _is_hangul(char)
    )  # fmt: skip


def _is_sea(char: str) -> bool:
    v = ord(char)
    return 0x0E00 <= v <= 0x0EFF or 0x1000 <= v <= 0x109F or 0x1780 <= v <= 0x17FF


def _is_indic(char: str) -> bool:
    return 0x0900 <= ord(char) <= 0x0DFF
