"""The search embedding model uses the MLX execution provider on Apple Silicon only."""

import sys
import types

from mcp_toolkit import search


def test_no_providers_off_mac(monkeypatch):
    monkeypatch.setattr(search.sys, "platform", "linux")
    assert search._providers() is None


def test_mlx_providers_on_apple_silicon(monkeypatch):
    calls = []
    fake = types.SimpleNamespace(register_execution_provider_library=lambda: calls.append(True))
    monkeypatch.setitem(sys.modules, "onnxruntime_ep_mlx", fake)
    monkeypatch.setattr(search.sys, "platform", "darwin")
    monkeypatch.setattr(search.platform, "machine", lambda: "arm64")
    monkeypatch.setattr(search, "_EP_REGISTERED", False)
    assert search._providers() == ["MLXExecutionProvider", "CPUExecutionProvider"]
    assert calls == [True]
    assert search._providers() == ["MLXExecutionProvider", "CPUExecutionProvider"]
    assert calls == [True]  # registered once per process


def test_no_providers_when_the_extra_is_missing(monkeypatch):
    monkeypatch.setattr(search.sys, "platform", "darwin")
    monkeypatch.setattr(search.platform, "machine", lambda: "arm64")
    monkeypatch.setitem(sys.modules, "onnxruntime_ep_mlx", None)
    assert search._providers() is None
