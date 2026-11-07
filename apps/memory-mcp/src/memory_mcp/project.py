"""Stable, explicit project scope selection."""

import hashlib
import subprocess
from pathlib import Path


def project_scope(path: Path | str) -> str:
    folder = Path(path).expanduser().resolve(strict=True)
    if not folder.is_dir():
        raise ValueError(f"project path is not a directory: {folder}")
    root = folder
    try:
        result = subprocess.run(
            ["git", "-C", str(folder), "rev-parse", "--path-format=absolute", "--git-common-dir"],
            capture_output=True, text=True, check=True, timeout=5,
        )
        common = Path(result.stdout.strip()).resolve(strict=True)
        root = common.parent if common.name == ".git" else common
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    digest = hashlib.sha256(str(root).encode()).hexdigest()
    return f"project:{root.name}:{digest}"
