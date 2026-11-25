"""Local AI models for media files."""

import os

# ONNX Runtime sends telemetry by default, also on macOS and Linux: it writes a device ID and an event database
# under `Microsoft/DeveloperTools`. `onnxruntime.disable_telemetry_events()` does not stop that; this variable
# does, if it is set before ONNX Runtime starts, so it is set here, ahead of every import. Export
# ORT_DISABLE_TELEMETRY=0 to opt back in.
os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")
