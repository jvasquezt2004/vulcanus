# Adding a CLI capability

Use a CLI for independent file operations, batch processing, or a library environment the agent can script. Use MCP when a running process needs to retain a live session, loaded models, or shared results. A skill explains when and how to use either interface.

The desktop discovers CLI and MCP capabilities through the same catalog. CLI commands run through the harness's shell, inside the existing Linux sandbox. They need no MCP server or search index. The charts project is a complete example: [manifest](../apps/charts-mcp/vulcanus-capability.json), [entry point](../apps/charts-mcp/src/charts_mcp/main.py), and [skill](../skills/chart-selection/SKILL.md).

## 1. Build a command

Any executable can be a capability. Give it useful help, stable exit codes, machine-readable output, and file paths relative to the caller's working folder. Keep diagnostics on stderr. A useful convention is `<command> list` and `<command> <operation> --help`.

For Python, the shared toolkit generates flags and validation from the same `Tool` classes used by MCP. For example, create `apps/stats-cli/src/stats_cli/main.py` and an empty `__init__.py` beside it:

```python
import sys

from mcp_toolkit import Tool, run_cli
from pydantic import BaseModel, Field


class SummaryArgs(BaseModel):
    values: list[float] = Field(min_length=1, description="Numbers to summarize.")


class SummaryResult(BaseModel):
    count: int
    mean: float


class Summarize(Tool[SummaryArgs, SummaryResult]):
    name = "summarize"
    description = "Count numbers and calculate their mean."

    def run(self, args: SummaryArgs) -> SummaryResult:
        return SummaryResult(count=len(args.values), mean=sum(args.values) / len(args.values))


def main():
    raise SystemExit(run_cli("stats", [Summarize()], sys.argv[1:]))
```

In `apps/stats-cli/pyproject.toml`:

```toml
[project]
name = "stats-cli"
version = "0.1.0"
requires-python = ">=3.13"
dependencies = ["mcp-toolkit", "pydantic>=2"]

[project.scripts]
stats = "stats_cli.main:main"

[tool.uv.sources]
mcp-toolkit = { path = "../../packages/mcp-toolkit", editable = true }

[build-system]
requires = ["uv_build>=0.13.5,<0.14.0"]
build-backend = "uv_build"
```

Run from the repository root:

```sh
uv sync --project apps/stats-cli
uv run --no-sync --project apps/stats-cli stats list
uv run --no-sync --project apps/stats-cli stats summarize --values 3 6 9
```

The result is `{"count":3,"mean":6.0}`. `run_cli` supports `--json` for nested arguments; individual flags override matching JSON fields. Boolean fields get `--flag` / `--no-flag`, and lists accept multiple values. Exit codes are 0 for success, 1 for execution failure and 2 for invalid arguments. A CLI-only entry point calls `run_cli`; an existing dual-interface server can keep `run_server` for its MCP entry point.

## 2. Add the desktop manifest

Create `apps/stats-cli/vulcanus-capability.json`:

```json
{
  "id": "stats",
  "kind": "cli",
  "name": "Statistics",
  "description": "Summarize numeric data with the stats command.",
  "command": "stats",
  "overrideEnv": "VULCANUS_STATS_PROJECT"
}
```

`id` is the stable settings key; use ASCII letters, numbers, underscores or hyphens. `command` names the executable or Python console script. `overrideEnv` optionally points to a project directory and must be set before starting the desktop. `projectArgs`, if present, adds those arguments followed by the selected workspace path to the command prefix. `startupContext` is reserved for MCP capabilities.

In a checkout, the app finds projects under `apps/`. A generic manifest takes precedence over `vulcanus-mcp.json` in the same project; this lets an existing project switch its desktop interface while retaining its external MCP entry point. Existing MCP manifests remain supported; omitting `kind` means `mcp`.

If the project has `pyproject.toml` and uv is available, the app resolves the command to `uv run --project /absolute/project command`. Linux adds `--no-sync`: prepare dependencies with `uv sync` before launching the app because project runtimes are mounted read-only. Missing CLI console scripts appear as unavailable with a preparation hint. Without a Python project, it resolves the executable on the desktop's login PATH. Rust and other native binaries use the same manifest.

The build bundles manifests, not executables or Python environments. For an installed app, install the command separately, for example from the repository root:

```sh
uv tool install --with ./packages/mcp-toolkit ./apps/stats-cli
```

For an installed app to discover a new capability without rebuilding, copy the manifest to its data directory under `capabilities/stats.json` (normally `~/.local/share/dev.vulcanus.ui/capabilities/` on Linux). These manifests override checkout and bundled entries with the same ID. An existing override can therefore keep an old MCP interface active until you update or remove it. The bundled resource directory retains its legacy name `mcp-capabilities/` and holds both kinds.

## 3. Add instructions for the agent

Create `skills/statistics/SKILL.md` using the [skill guide](../skills/README.md). State what questions the command answers, then direct the agent to `stats list` and the selected operation's `--help`. Let help describe the exact parameters.

On a new session, the app supplies enabled, available CLI capabilities as a JSON catalog containing each exact invocation prefix as an argv array. A skill's `stats ...` means that prefix followed by its arguments. This handles checkouts where `stats` is not on PATH without installing global aliases. Skills and CLI enable switches are independent.

CLI capabilities appear in **Capabilities and skills** with a **CLI** label. Discovery runs before each turn. Changes to resolved commands or their availability start a fresh session for all harnesses; the visible transcript remains, while the new session receives current instructions. MCP routing continues to handle only MCP capabilities.

On Linux, enabled CLI executable/project paths and their supported runtime dependencies receive read-only grants. The selected workspace remains writable. Keep tool installations outside that workspace; overlapping grants are rejected. The private base Python still contains only NumPy and pandas; invoke the capability's command to use its extra libraries. Disabling a capability removes its app-provided instructions and grants on the next turn; it is not an executable denylist for files available elsewhere in the sandbox. See [sandbox behavior](../README.md#linux-harness-sandbox).

## 4. Validate before removing an MCP interface

For charts, first run `uv sync --project apps/charts-mcp`, then start or rebuild the desktop and refresh capabilities. **Chart generation** should say **CLI**. In a separate working folder, try:

- A bar chart from CSV, then a second chart in the same chat.
- A chart with `--png` and several charts in one batch.
- A custom subplot through `charts run script.py` with `include_plotlyjs=True` so the board needs no external scripts.
- Disable and re-enable the capability, then repeat in Claude Code, Codex and OpenCode.

Verify generated files, board rendering, and that charts use shell calls rather than `search_tools`. Keep the chart MCP entry point until these app-level checks pass. Model and memory MCP servers serve separate purposes.

The opt-in Rust integration test exercises actual discovery, CLI execution, custom scripts and host-file isolation through the sandbox under each harness profile, without model API calls:

```sh
cargo test --manifest-path apps/vulcanus-ui/src-tauri/Cargo.toml live_charts_cli_uses_discovery_and_sandbox_for_each_harness -- --ignored --nocapture
```

It requires prepared charts dependencies, Linux sandbox helpers and network access, and provisions a temporary private Python runtime. It tests the command path, not whether each model chooses it. See uv's [project execution documentation](https://docs.astral.sh/uv/concepts/projects/run/) for `--project` and `--no-sync` behavior.
