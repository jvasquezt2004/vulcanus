"""Eraser on ONNX Runtime (CPU)."""

from collections.abc import Callable
from pathlib import Path

import numpy as np
import onnxruntime


def load(weights: Path) -> Callable[[np.ndarray], np.ndarray]:
    # Telemetry is switched off in `media_mcp/__init__.py`. This call is for Windows, whose event tracing is reported
    # to follow the API rather than that variable.
    onnxruntime.disable_telemetry_events()
    options = onnxruntime.SessionOptions()
    # With memory patterns on, memory kept growing over the first calls on the server's worker threads
    # (macOS: 330 MB for the whole tool, against 250 MB with them off, at the same speed).
    options.enable_mem_pattern = False
    session = onnxruntime.InferenceSession(str(weights), options, providers=["CPUExecutionProvider"])

    def run(batch: np.ndarray) -> np.ndarray:
        return session.run(["alpha"], {"image": batch})[0]

    return run
