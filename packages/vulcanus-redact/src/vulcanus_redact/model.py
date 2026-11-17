from __future__ import annotations

from pathlib import Path
from typing import Any, ClassVar, Self, Sequence

from vulcanus_redact.assets import Assets, fetch
from vulcanus_redact.mlx import mlx_for
from vulcanus_redact.runtime import LiteRtRunner, OrtRunner, Runner


class Model:
    """What every model repeats: download its files, keep them, build runners.

    A model declares which repo and files it needs, loads its graphs in `setup`,
    and adds one public method that does the real work (`transcribe`, `classify`...):

        class Toxic(Model):
            repo_id = "desert-ant-labs/toxic"
            patterns = ("toxic.onnx", "tokenizer.json", "toxic_meta.json")

            def setup(self):
                self.runner = self.graph("toxic.onnx")

    A model with its own option (Voz's `precision="fp32"`) declares it in two places: a
    keyword on `files`, so it can choose what to download, and on `__init__`, so it can
    remember it for `setup`. `from_pretrained` hands extra keywords to both, so a typo
    raises a TypeError instead of being ignored.
    """

    repo_id: ClassVar[str]
    patterns: ClassVar[Sequence[str]] = ()
    revision: ClassVar[str] = "main"  # a model whose weights repo changed layout pins the commit its code was written for

    def __init__(
        self,
        assets: Assets,
        *,
        providers: Sequence[str] = ("CPUExecutionProvider",),
        num_threads: int | None = None,
    ):
        self.assets = assets
        self.providers = providers
        self.num_threads = num_threads
        self.setup()

    @classmethod
    def files(cls) -> Sequence[str]:
        """Repo files (glob patterns) to download."""
        return cls.patterns

    @classmethod
    def from_pretrained(
        cls,
        repo_id: str | None = None,
        *,
        revision: str | None = None,
        cache_dir: str | Path | None = None,
        local_files_only: bool = False,
        providers: Sequence[str] = ("CPUExecutionProvider",),
        num_threads: int | None = None,
        **options: Any,
    ) -> Self:
        assets = fetch(
            repo_id or cls.repo_id,
            cls.files(**options),
            revision=revision or cls.revision,
            cache_dir=cache_dir,
            local_files_only=local_files_only,
        )
        return cls(assets, providers=providers, num_threads=num_threads, **options)

    load = from_pretrained  # the JS SDK's spelling: `await Voz.load()`

    def setup(self) -> None:
        """Load graphs and sidecar files. Runs once, after the assets exist."""

    def graph(self, name: str) -> Runner:
        """Load one graph (`.onnx`, `.tflite`, or converted MLX weights) from the assets.

        On Apple Silicon an ONNX graph runs as MLX when a converted copy exists (or
        can be made from the file just downloaded); otherwise ONNX Runtime gets the
        MLX execution provider, falling back to CPU for unsupported operators.
        """
        path = self.assets.path(name)
        if path.suffix == ".tflite":
            return LiteRtRunner(path, num_threads=self.num_threads)
        runner, providers = mlx_for(path, self.assets, self.providers)
        if runner is not None:
            return runner
        return OrtRunner(path, providers=providers, num_threads=self.num_threads)
