from __future__ import annotations

import sys
import types
from pathlib import Path

import numpy as np
import pytest

import vulcanus_redact.model as model_module
from vulcanus_redact import mlx as mlx_module
from vulcanus_redact.assets import Assets
from vulcanus_redact.model import Model
from vulcanus_redact.runtime import MlxRunner


class FakeMx:
    """Just enough of mlx.core to exercise MlxRunner without the optional dependency."""

    @staticmethod
    def array(value):
        return np.asarray(value)

    @staticmethod
    def eval(*_arrays):
        return None


@pytest.fixture
def fake_mlx(monkeypatch):
    core = FakeMx()
    monkeypatch.setitem(sys.modules, "mlx.core", core)
    monkeypatch.setitem(sys.modules, "mlx", types.SimpleNamespace(core=core))


def test_detection_can_be_overridden(monkeypatch):
    monkeypatch.setenv("VULCANUS_MLX", "1")
    assert mlx_module.is_apple_silicon() is True
    monkeypatch.setenv("VULCANUS_MLX", "0")
    assert mlx_module.is_apple_silicon() is False
    monkeypatch.delenv("VULCANUS_MLX")
    assert isinstance(mlx_module.is_apple_silicon(), bool)


def test_cache_key_includes_versions(tmp_path):
    a = mlx_module.Capabilities(True, True, True, "0.32.4", "0.0.5")
    b = mlx_module.Capabilities(True, True, True, "0.33.0", "0.0.5")
    key = mlx_module.graph_key("org/model", "main", "a.onnx", a)
    assert key == mlx_module.graph_key("org/model", "main", "a.onnx", a)
    assert key != mlx_module.graph_key("org/model", "main", "a.onnx", b)
    assert key != mlx_module.graph_key("org/model", "main", "b.onnx", a)


def test_spec_for_matches_repo_paths_and_basenames():
    spec = mlx_module.spec_for("desert-ant-labs/who", "onnx-int8/voice_3256.onnx")
    assert spec is not None and spec.preconvert is True
    assert mlx_module.spec_for("desert-ant-labs/who", "voice_3256.onnx") == spec
    assert mlx_module.spec_for("desert-ant-labs/who", "unknown.onnx") is None


def test_graph_io_roundtrip():
    io = mlx_module.GraphIO(
        input_names=("ids", "mask"),
        output_names=("logits",),
        input_shapes={"ids": (1, 128), "mask": (1, "seq")},
        dtypes={"ids": "int64", "mask": "int64"},
        dynamic=True,
    )
    assert mlx_module.GraphIO.from_json(io.to_json()) == io


def test_manifest_roundtrip_and_corruption(tmp_path):
    cache = tmp_path / "mlx"
    mlx_module._write_manifest(cache, {"version": 2, "entries": {"k": {"status": "converted"}}})
    assert mlx_module._read_manifest(cache)["entries"]["k"]["status"] == "converted"
    (cache / "manifest.json").write_text("not json")
    assert mlx_module._read_manifest(cache) == {"version": mlx_module.SETUP_VERSION, "entries": {}}


def test_mlx_runner_maps_named_inputs_and_outputs(fake_mlx):
    runner = MlxRunner(
        lambda ids, mask: (ids + mask, ids * 0),
        input_names=("ids", "mask"),
        output_names=("logits", "unused"),
        dtypes={"ids": "int64", "mask": "int64"},
    )
    result = runner({"ids": [1, 2], "mask": [3, 4]}, outputs=["logits"])
    assert list(result) == ["logits"]
    assert result["logits"].tolist() == [4, 6]
    assert all(v.dtype == np.dtype("int64") for v in result.values())


def test_mlx_for_is_a_noop_off_mac(monkeypatch):
    monkeypatch.setattr(mlx_module, "is_apple_silicon", lambda: False)
    runner, providers = mlx_module.mlx_for(Path("a.onnx"), Assets("org/m", "rev", Path(".")), ("CPUExecutionProvider",))
    assert runner is None and providers == ("CPUExecutionProvider",)


def test_explicit_providers_win(monkeypatch):
    monkeypatch.setattr(mlx_module, "is_apple_silicon", lambda: True)
    given = ("CUDAExecutionProvider",)
    runner, providers = mlx_module.mlx_for(Path("a.onnx"), Assets("org/m", "rev", Path(".")), given)
    assert runner is None and providers == given


def test_mlx_for_uses_a_converted_graph(monkeypatch):
    sentinel = object()
    monkeypatch.setattr(mlx_module, "is_apple_silicon", lambda: True)
    monkeypatch.setattr(mlx_module, "load_converted", lambda *a, **k: sentinel)
    runner, providers = mlx_module.mlx_for(Path("a.onnx"), Assets("org/m", "rev", Path(".")), mlx_module.DEFAULT_PROVIDERS)
    assert runner is sentinel and providers == mlx_module.DEFAULT_PROVIDERS


def test_mlx_for_falls_back_to_the_execution_provider(monkeypatch):
    seen = []
    monkeypatch.setattr(mlx_module, "is_apple_silicon", lambda: True)
    monkeypatch.setattr(mlx_module, "load_converted", lambda *a, **k: None)
    monkeypatch.setattr(mlx_module, "record_conversion", lambda *a, **k: {"status": "failed", "reason": "ops"})
    monkeypatch.setattr(mlx_module, "capabilities", lambda: mlx_module.Capabilities(True, False, True))
    monkeypatch.setattr(mlx_module, "register_mlx_ep", lambda: seen.append("ep") or True)
    runner, providers = mlx_module.mlx_for(Path("a.onnx"), Assets("org/m", "rev", Path(".")), mlx_module.DEFAULT_PROVIDERS)
    assert runner is None and providers == mlx_module.MLX_PROVIDERS and seen == ["ep"]


def test_mlx_for_keeps_cpu_without_the_execution_provider(monkeypatch):
    monkeypatch.setattr(mlx_module, "is_apple_silicon", lambda: True)
    monkeypatch.setattr(mlx_module, "load_converted", lambda *a, **k: None)
    monkeypatch.setattr(mlx_module, "record_conversion", lambda *a, **k: {"status": "failed"})
    monkeypatch.setattr(mlx_module, "capabilities", lambda: mlx_module.Capabilities(True, False, False))
    monkeypatch.setattr(mlx_module, "register_mlx_ep", lambda: False)
    _, providers = mlx_module.mlx_for(Path("a.onnx"), Assets("org/m", "rev", Path(".")), mlx_module.DEFAULT_PROVIDERS)
    assert providers == mlx_module.DEFAULT_PROVIDERS


def test_startup_is_a_noop_off_mac(monkeypatch):
    monkeypatch.setattr(mlx_module, "is_apple_silicon", lambda: False)
    monkeypatch.setattr(mlx_module, "register_mlx_ep", lambda: pytest.fail("must not register off Mac"))
    mlx_module.prepare_mlx_startup()
    mlx_module.start_mlx_setup()


def test_model_graph_uses_the_mlx_runner(monkeypatch, tmp_path):
    sentinel = object()
    seen = {}

    class Dummy(Model):
        repo_id = "org/dummy"
        patterns = ("a.onnx",)

    (tmp_path / "a.onnx").touch()
    monkeypatch.setattr(model_module, "mlx_for", lambda path, assets, providers: (sentinel, providers))
    monkeypatch.setattr(model_module, "OrtRunner", lambda *a, **k: pytest.fail("ONNX runner must not be built"))
    model = Dummy(Assets("org/dummy", "abc", tmp_path))
    assert model.graph("a.onnx") is sentinel
