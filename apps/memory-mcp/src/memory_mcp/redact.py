"""Personal-data redaction for memory_recall(redact=true), through Desert Ant Labs' Redact model.

The memory server runs no model of its own: it calls ``vulcanus-models redact-texts``, which runs
Redact through the official JavaScript SDK (``@desert-ant-labs/redact``), so every redaction is covered by
the SDK's license. Where ``vulcanus-models`` is unavailable, redaction fails with a reason and nothing is
returned unredacted. Same behaviour as the Bun port (apps/memory/src/redact.ts).

Finding ``vulcanus-models``: ``VULCANUS_MODELS_DIR`` (its project, as the desktop's override), then the
command on PATH, then the sibling ``apps/models`` of a checkout, run with ``bun``.
"""

import json
import os
import platform
import shutil
import subprocess
import sys
from collections.abc import Mapping
from pathlib import Path

# Where Desert Ant Labs' native libraries exist (apps/models/vulcanus-mcp.json `platforms`).
MODEL_PLATFORMS = ("darwin-arm64", "linux-x64", "linux-arm64")
_SIBLING = Path(__file__).resolve().parents[3] / "models"


class RedactionUnavailable(Exception):
    """Redaction cannot run here; the message says why."""


def platform_key() -> str:
    system = {"darwin": "darwin", "linux": "linux", "win32": "windows"}.get(sys.platform, sys.platform)
    machine = platform.machine().lower()
    return f"{system}-{ {'aarch64': 'arm64', 'x86_64': 'x64', 'amd64': 'x64'}.get(machine, machine) }"


def _entry(project: Path) -> Path | None:
    return next((project / e for e in ("dist/index.js", "src/index.ts") if (project / e).is_file()), None)


def models_command(env: Mapping[str, str] | None = None, sibling: Path = _SIBLING) -> list[str] | None:
    """The argv that runs ``vulcanus-models``, or None when it cannot be found."""
    env = os.environ if env is None else env
    search = env.get("PATH", "")

    def with_bun(entry: Path | None) -> list[str] | None:
        bun = shutil.which("bun", path=search)
        return [bun, str(entry)] if entry and bun else None

    if override := env.get("VULCANUS_MODELS_DIR", "").strip():
        return with_bun(_entry(Path(override)))
    if on_path := shutil.which("vulcanus-models", path=search):
        return [on_path]
    return with_bun(_entry(sibling) if (sibling / "package.json").is_file() else None)


class ModelRedactor:
    """Replaces personal data with placeholders like [GIVEN_NAME_1] (labels: all but ORG, confidence 0.6).

    Each text is redacted on its own; a placeholder means the same value in every text."""

    def __init__(self, command: list[str] | None = None):
        self.command = command

    def redact(self, texts: list[str]) -> list[str]:
        if platform_key() not in MODEL_PLATFORMS:
            raise RedactionUnavailable(f"the Redact model does not run on this computer ({platform_key()}); it runs on {', '.join(MODEL_PLATFORMS)}")
        command = self.command or models_command()
        if not command:
            raise RedactionUnavailable("it needs the Vulcanus model tools (`vulcanus-models`) and bun, which are not installed")
        # The texts go through stdin, not argv (visible to other processes) or a file: the real values stay in memory.
        try:
            done = subprocess.run([*command, "redact-texts"], input=json.dumps({"texts": texts}), capture_output=True, text=True, encoding="utf-8")
        except OSError as e:
            raise RedactionUnavailable(f"`vulcanus-models` could not start: {e}") from e
        if done.returncode != 0:
            lines = [line for line in done.stderr.strip().splitlines() if line]
            raise RedactionUnavailable(f"the Redact model failed: {lines[-1] if lines else f'exit status {done.returncode}'}")
        try:
            redacted = json.loads(done.stdout)["texts"]
        except (ValueError, KeyError, TypeError) as e:
            raise RedactionUnavailable("the Redact model returned no text") from e
        if not isinstance(redacted, list) or len(redacted) != len(texts) or not all(isinstance(t, str) for t in redacted):
            raise RedactionUnavailable("the Redact model returned no text")
        return redacted
