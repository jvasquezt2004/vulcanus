from pathlib import Path

import pytest

import vulcanus_redact.model as model_module
from vulcanus_redact.assets import Assets
from vulcanus_redact.model import Model


class Dummy(Model):
    repo_id = "org/dummy"
    patterns = ("a.onnx", "meta.json")


class Variant(Dummy):
    def __init__(self, assets: Assets, *, flag: bool = False, **kwargs):
        self.flag = flag
        super().__init__(assets, **kwargs)

    @classmethod
    def files(cls, *, flag: bool = False) -> list[str]:
        return ["b.onnx"] if flag else ["a.onnx"]


def fake_fetch(calls: dict, root: Path):
    def fetch(repo_id, patterns, **kwargs):
        calls.update(repo_id=repo_id, patterns=list(patterns), **kwargs)
        return Assets(repo_id=repo_id, revision="abc", root=root)

    return fetch


def test_from_pretrained_downloads_the_declared_files(monkeypatch, tmp_path):
    calls: dict = {}
    monkeypatch.setattr(model_module, "fetch", fake_fetch(calls, tmp_path))
    model = Dummy.from_pretrained(revision="v1", local_files_only=True)
    assert isinstance(model, Dummy)
    assert calls["repo_id"] == "org/dummy"
    assert calls["patterns"] == ["a.onnx", "meta.json"]
    assert calls["revision"] == "v1" and calls["local_files_only"] is True


def test_repo_id_can_be_overridden(monkeypatch, tmp_path):
    calls: dict = {}
    monkeypatch.setattr(model_module, "fetch", fake_fetch(calls, tmp_path))
    Dummy.from_pretrained("someone/fork")
    assert calls["repo_id"] == "someone/fork"


def test_options_reach_files_and_init(monkeypatch, tmp_path):
    calls: dict = {}
    monkeypatch.setattr(model_module, "fetch", fake_fetch(calls, tmp_path))
    model = Variant.from_pretrained(flag=True)
    assert calls["patterns"] == ["b.onnx"]
    assert model.flag is True


def test_unknown_option_is_an_error(monkeypatch, tmp_path):
    monkeypatch.setattr(model_module, "fetch", fake_fetch({}, tmp_path))
    with pytest.raises(TypeError):
        Variant.from_pretrained(flga=True)


def test_graph_uses_the_models_providers_and_threads(monkeypatch, tmp_path):
    seen: dict = {}

    class FakeRunner:
        def __init__(self, path, *, providers, num_threads):
            seen.update(path=path, providers=providers, num_threads=num_threads)

    (tmp_path / "a.onnx").touch()
    monkeypatch.setattr(model_module, "OrtRunner", FakeRunner)
    model = Dummy(Assets("org/dummy", "abc", tmp_path), providers=("CUDAExecutionProvider",), num_threads=2)
    model.graph("a.onnx")
    assert seen == {"path": tmp_path / "a.onnx", "providers": ("CUDAExecutionProvider",), "num_threads": 2}
