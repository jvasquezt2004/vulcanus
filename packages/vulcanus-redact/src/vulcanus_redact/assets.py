from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

from huggingface_hub import snapshot_download


@dataclass(frozen=True)
class Assets:
    """A resolved, local snapshot of (part of) a Hugging Face repo."""

    repo_id: str
    revision: str
    root: Path

    def path(self, name: str) -> Path:
        p = self.root / name
        if not p.is_file():
            raise FileNotFoundError(f"{name} is not in {self.repo_id}@{self.revision[:8]}")
        return p

    def json(self, name: str) -> Any:
        return json.loads(self.path(name).read_text())

    def files(self) -> list[str]:
        return sorted(str(p.relative_to(self.root)) for p in self.root.rglob("*") if p.is_file())


def fetch(
    repo_id: str,
    patterns: Sequence[str],
    *,
    revision: str = "main",
    cache_dir: str | Path | None = None,
    local_files_only: bool = False,
) -> Assets:
    """Download only the files matching `patterns` and return where they live.

    With `local_files_only=True` nothing touches the network and `revision` is
    resolved from the local cache.
    """
    root = Path(
        snapshot_download(
            repo_id=repo_id,
            revision=revision,
            cache_dir=cache_dir,
            allow_patterns=list(patterns),
            local_files_only=local_files_only,
        )
    )
    # the snapshot directory is named after the commit sha
    return Assets(repo_id=repo_id, revision=root.name, root=root)
