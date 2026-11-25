"""Eraser on Apple MLX (GPU), using the model repository's own network definition."""

from collections.abc import Callable
from pathlib import Path

import mlx.core as mx
import numpy as np

from media_mcp.models.eraser.network_mlx import load_model


def load(weights: Path) -> Callable[[np.ndarray], np.ndarray]:
    model = load_model(weights)
    # Required, not an optimization. MLX loads weights lazily, bound to the loading thread's stream, and the MCP
    # toolkit runs each call on whichever worker thread is free. Unevaluated weights then fail on another thread
    # with "There is no Stream(cpu, 1) in current thread".
    mx.eval(model.parameters())

    def run(batch: np.ndarray) -> np.ndarray:
        alpha = np.array(model(mx.array(batch)))
        # MLX keeps freed GPU buffers for reuse. Returning them after each photo costs about 4 ms and saves about
        # 270 MB for as long as the server sits idle.
        mx.clear_cache()
        return alpha

    return run
