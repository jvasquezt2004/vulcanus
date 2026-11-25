"""Eraser: RGB photo in, alpha matte out. The weights are CC BY-NC 4.0 (non-commercial).

The network takes `[1, 3, 512, 512]` float32 RGB in [0, 1] (ImageNet normalization is inside it) and returns
`[1, 1, 512, 512]` alpha in [0, 1]. It runs on MLX on Apple Silicon and on ONNX Runtime everywhere else; only
the file for the chosen runtime is downloaded.
"""

from __future__ import annotations

import os
import platform
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Literal

import numpy as np
from huggingface_hub import hf_hub_download
from PIL import Image

Backend = Literal["mlx", "onnx"]

REPO_ID = "JvasquezT/eraser"
# Pinned, so an upload to the model repository changes nothing until this is updated
# (together with `network_mlx.py`, which is a copy of the repository's `model_mlx.py` at this commit).
REVISION = "c6b517a9649ba557f7ac83c22d3fbf36e47a68f5"
WEIGHTS: dict[Backend, str] = {"mlx": "mlx/model.safetensors", "onnx": "onnx/model.onnx"}
SIZE = 512


def default_backend() -> Backend:
    """MLX on Apple Silicon, ONNX Runtime elsewhere. `MEDIA_MLX=0` forces ONNX Runtime."""
    apple_silicon = sys.platform == "darwin" and platform.machine() == "arm64"
    return "mlx" if apple_silicon and os.environ.get("MEDIA_MLX", "").strip() != "0" else "onnx"


def _runtime(backend: Backend) -> Callable[[Path], Callable[[np.ndarray], np.ndarray]]:
    # Imported here so that starting the server loads neither runtime, and MLX is never needed off a Mac.
    if backend == "mlx":
        from media_mcp.models.eraser import runtime_mlx

        return runtime_mlx.load
    if backend == "onnx":
        from media_mcp.models.eraser import runtime_onnx

        return runtime_onnx.load
    raise ValueError(f"unknown backend {backend!r}; choose from {sorted(WEIGHTS)}")


def to_input(photo: Image.Image) -> np.ndarray:
    """The whole photo squeezed to 512x512 (no letterboxing), channels first, in [0, 1]."""
    resized = photo.convert("RGB").resize((SIZE, SIZE), Image.Resampling.BILINEAR)
    return np.asarray(resized, dtype=np.float32).transpose(2, 0, 1)[None] / 255


def to_mask(alpha: np.ndarray) -> Image.Image:
    if alpha.shape != (1, 1, SIZE, SIZE):
        raise RuntimeError(f"the model returned shape {alpha.shape} instead of {(1, 1, SIZE, SIZE)}")
    if not np.isfinite(alpha).all():
        raise RuntimeError("the model returned values that are not numbers")
    return Image.fromarray(np.rint(alpha[0, 0].clip(0, 1) * 255).astype(np.uint8))


class Eraser:
    def __init__(self, backend: Backend, network: Callable[[np.ndarray], np.ndarray]):
        self.backend = backend
        self._network = network

    @classmethod
    def load(cls, backend: Backend | None = None, *, local_files_only: bool = False) -> Eraser:
        """Download the runtime's weights on first use and load them."""
        backend = backend or default_backend()
        load_network = _runtime(backend)
        weights = hf_hub_download(REPO_ID, WEIGHTS[backend], revision=REVISION, local_files_only=local_files_only)
        return cls(backend, load_network(Path(weights)))

    def alpha(self, batch: np.ndarray) -> np.ndarray:
        """The network itself: `[1, 3, 512, 512]` in, `[1, 1, 512, 512]` out."""
        return self._network(batch)

    def matte(self, photo: Image.Image) -> Image.Image:
        """The alpha matte of `photo` at the photo's own size ("L" mode): 255 keeps a pixel, 0 removes it."""
        return to_mask(self.alpha(to_input(photo))).resize(photo.size, Image.Resampling.BILINEAR)
