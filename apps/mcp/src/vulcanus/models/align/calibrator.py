from __future__ import annotations

import struct
from dataclasses import dataclass

import numpy as np


@dataclass
class _Tree:
    value: np.ndarray
    threshold: np.ndarray
    feature: np.ndarray
    left: np.ndarray
    right: np.ndarray
    is_leaf: np.ndarray
    missing_left: np.ndarray


class Calibrator:
    """Turns the two stages' predictions into a final timing correction, in seconds.

    A gradient-boosted tree ensemble: the correction is a baseline plus the leaf value reached
    in each tree. Container `calibrator.bin`: the magic "ALGN", u32 version (1), u32 feature
    count, u32 tree count, f32 baseline; then per tree a u32 node count and 16-byte nodes
    (f32 value, f32 threshold, u8 feature, u8 flags [bit 0 leaf, bit 1 missing goes left],
    u16 left, u16 right, u16 unused).
    """

    def __init__(self, raw: bytes):
        if raw[:4] != b"ALGN" or struct.unpack_from("<I", raw, 4)[0] != 1:
            raise ValueError("not a version 1 Align calibrator")
        self.feature_count, tree_count, self.baseline = struct.unpack_from("<IIf", raw, 8)
        offset = 20
        node = np.dtype([("value", "<f4"), ("threshold", "<f4"), ("feature", "u1"), ("flags", "u1"), ("left", "<u2"), ("right", "<u2"), ("pad", "<u2")])
        self.trees: list[_Tree] = []
        for _ in range(tree_count):
            (count,) = struct.unpack_from("<I", raw, offset)
            nodes = np.frombuffer(raw, node, count, offset + 4)
            offset += 4 + count * node.itemsize
            self.trees.append(
                _Tree(nodes["value"], nodes["threshold"], nodes["feature"], nodes["left"], nodes["right"], nodes["flags"] & 1 != 0, nodes["flags"] & 2 != 0)
            )
        if offset != len(raw) or self.feature_count != 27:
            raise ValueError("Align calibrator is malformed")

    def correction(self, features: list[float] | np.ndarray) -> float:
        if len(features) != self.feature_count:
            return 0.0
        total = np.float32(self.baseline)
        for tree in self.trees:
            i = 0
            while not tree.is_leaf[i]:
                value = features[tree.feature[i]]
                if np.isnan(value):
                    i = tree.left[i] if tree.missing_left[i] else tree.right[i]
                else:
                    i = tree.left[i] if np.float32(value) <= tree.threshold[i] else tree.right[i]
            total += tree.value[i]
        return float(total)
