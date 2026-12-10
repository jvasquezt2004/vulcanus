# Adding a CLI capability

Use a CLI for independent file operations, batch processing, or a library environment the agent can script. Use MCP when a running process needs to retain a live session, loaded models, or shared results. A skill explains when and how to use either interface. For the whole path (CLI + skill, installing the CLI's npm or PyPI libraries, and scripts bundled inside a skill), see [adding-a-skill.md](adding-a-skill.md).

The desktop discovers CLI and MCP capabilities through the same catalog. CLI commands run **on the host** through the app's supervisor and a stdio bridge from the sandboxed harness; they need no MCP server or search index. Only register commands you trust. A manifest can set `"runtime": "sandbox"` to keep a dependency-free CLI inside the sandbox instead. The charts project is a complete example: [manifest](../apps/charts/vulcanus-capability.json) (the Bun port — the desktop prefers it), [entry point](../apps/charts/src/index.ts), [the Python fallback](../apps/charts-mcp/vulcanus-capability.json) (used when the Bun port is unavailable), and [skill](../skills/chart-selection/SKILL.md).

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
dependencies = ["mcp-toolkit", "pydantic>=2"]  # base only: pydantic; the CLI needs no mcp extra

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

`id` is the stable settings key; use ASCII letters, numbers, underscores or hyphens. `command` names the executable or Python console script. `runtime` defaults to `"host"` (set `"sandbox"` for a dependency-free CLI that needs no project environment). `extras` lists uv extras to pass as `--extra` to the host `uv run`, for example `["mlx"]`. `overrideEnv` optionally points to a project directory and must be set before starting the desktop. `projectArgs`, if present, adds those arguments followed by the selected workspace path to the command prefix. `startupContext` is reserved for MCP capabilities.

In a checkout, the app finds projects under `apps/`. A generic manifest takes precedence over `vulcanus-mcp.json` in the same project; this lets an existing project switch its desktop interface while retaining its external MCP entry point. Existing MCP manifests remain supported; omitting `kind` means `mcp`.

If the project has `pyproject.toml` and uv is available, the app resolves the command to `uv run --project /absolute/project command`. On macOS/Linux this runs on the host, so uv can sync the project and its extras on demand — `uv sync --extra mlx` works for a model CLI. Only sandboxed (`runtime: "sandbox"`) capabilities add `--no-sync` and require a pre-prepared `.venv`; those appear unavailable with a preparation hint. Without a Python project, it resolves the executable on the desktop's login PATH. Rust and other native binaries use the same manifest.

The build bundles manifests, not executables or Python environments. For an installed app, install the command separately, for example from the repository root:

```sh
uv tool install --with ./packages/mcp-toolkit ./apps/stats-cli
```

For an installed app to discover a new capability without rebuilding, copy the manifest to its data directory under `capabilities/stats.json` (normally `~/.local/share/dev.vulcanus.ui/capabilities/` on Linux). These manifests override checkout and bundled entries with the same ID. An existing override can therefore keep an old MCP interface active until you update or remove it. The bundled resource directory retains its legacy name `mcp-capabilities/` and holds both kinds.

## 3. Add instructions for the agent

Create `skills/statistics/SKILL.md` using the [skill guide](../skills/README.md). State what questions the command answers, then direct the agent to `stats list` and the selected operation's `--help`. Let help describe the exact parameters.

On a new session, the app supplies enabled, available CLI capabilities as a JSON catalog containing each exact invocation prefix as an argv array. A skill's `stats ...` means that prefix followed by its arguments. This handles checkouts where `stats` is not on PATH without installing global aliases. Skills and CLI enable switches are independent.

CLI capabilities appear in **Capabilities and skills** with a **CLI** label. Discovery runs before each turn. Changes to resolved commands or their availability start a fresh session for all harnesses; the visible transcript remains, while the new session receives current instructions. MCP routing continues to handle only MCP capabilities.

On macOS and Linux the CLI runs on the host, so it sees your real dependencies, uv configuration and installed extras; the app does not need to grant its files into the sandbox. The selected workspace is still writable for agent scripts. Disabling a capability removes its app-provided instructions on the next turn; it is not an executable denylist. See [host capabilities](../README.md#host-capabilities-mcp-servers-and-clis) and [sandbox behavior](../README.md#linux-harness-sandbox).

## 4. Validate before removing an MCP interface

For charts, make sure the Bun port is available (`bun install` in `apps/charts`, or the desktop's PATH-installed `vulcanus-charts`) — or fall back to the Python charts-mcp project (`uv sync --project apps/charts-mcp`) — then start or rebuild the desktop and refresh capabilities. **Chart generation** should say **CLI**. In a separate working folder, try:

- A bar chart from CSV, then a second chart in the same chat.
- A chart with `--png` and several charts in one batch.
- A custom chart through `charts render --spec <spec.vl.json>` (local `data.url` files inlined; remote URLs rejected) — or, in the Python fallback, a custom subplot through `charts run script.py` with `include_plotlyjs=True` so the board needs no external scripts.
- Disable and re-enable the capability, then repeat in Claude Code, Codex and OpenCode.

Verify generated files, board rendering, and that charts use shell calls rather than `search_tools`. Keep the chart MCP entry point until these app-level checks pass. Model and memory MCP servers serve separate purposes.

The opt-in Rust integration test exercises actual discovery, CLI execution, custom scripts and host-file isolation under each harness profile, without model API calls:

```sh
cargo test --manifest-path apps/vulcanus-ui/src-tauri/Cargo.toml live_charts_cli_uses_discovery_and_sandbox_for_each_harness -- --ignored --nocapture
```

It requires prepared charts dependencies, sandbox helpers and network access, and provisions a temporary private Python runtime. It tests the command path, not whether each model chooses it. See uv's [project execution documentation](https://docs.astral.sh/uv/concepts/projects/run/) for `--project` and `--no-sync` behavior.

## 5. Other languages: TypeScript/Bun, Node, Go

The bridge only forwards stdio and argv, so a capability can be written in any language. Two patterns work without changing the desktop code:

**Compiled single binary (recommended for distribution).** Build a self-contained executable and put it on your login PATH:

```sh
bun build --compile ./src/index.ts --outfile my-cli
# or: go build -o my-cli ./cmd/my-cli
```

```json
{
  "id": "my-cli", "kind": "cli", "name": "My CLI", "description": "Does a thing.",
  "command": "my-cli"
}
```

Discovery resolves `my-cli` on the host PATH; the supervisor starts it directly. No project runtime, no `pyproject.toml`, no sandbox grants needed. The app binary is the only thing the sandbox sees (as the bridge stub).

**Bun workspace app (what `apps/algo` does).** Give the manifest the installed command name and a `bun` entry; the desktop runs `vulcanus-algo` when it is on PATH, otherwise `bun run <project>/dist/index.js` (when built) or the entry, with the bundled pinned bun when the user has none:

```json
{
  "id": "algo", "kind": "cli", "name": "Algorithms", "description": "Graphs, flows, geometry, matching and scheduling.",
  "command": "vulcanus-algo",
  "bun": "src/index.ts"
}
```

Add the app to the root `package.json` workspaces and build its CLI with `runCli` from `vulcanus-kit` (zod schemas, the same `list`/`--help`/`catalog`/exit-code contract as the Python toolkit). To ship it in releases and the Homebrew tap, add a `vulcanus.release` block to its `package.json` (`command`, `entries`, native `external` packages, `platforms`, a `smoke` test); `scripts/release/package.ts` and the release workflow pick it up. [`apps/algo`](../apps/algo) and [`skills/algorithms`](../skills/algorithms/SKILL.md) are a complete small example; [`apps/math`](../apps/math) and [`apps/ml`](../apps/ml) are the Python equivalents (`mcp-toolkit` base only, heavy imports inside `run`).

**Interpreter plus script.** Use `args` for the fixed prefix. Relative paths beginning with `./` or `../` resolve against the capability's project directory, so the manifest works in a checkout and in a bundle:

```json
{
  "id": "my-cli", "kind": "cli", "name": "My CLI", "description": "Does a thing.",
  "command": "bun",
  "args": ["run", "./src/index.ts"]
}
```

The host launch becomes `bun run /absolute/path/to/src/index.ts`, with the agent's subcommand and flags appended after it. The same shape works for `node` (`["dist/cli.js"]`), `python` (`["tool.py"]`) or any other interpreter. For a Python project with `pyproject.toml`, `command` and `args` are passed to `uv run --project ...` instead, and `extras` adds `--extra` flags; see the [MCP guide](adding-an-mcp-server.md#make-the-sdk-server-a-desktop-capability).

An MCP server in TypeScript works the same way: it only has to speak MCP over stdio. Give its manifest `command: "bun"` and `args: ["run", "./src/index.ts"]`, or point `command` at a compiled binary. The harness's MCP config still uses the bridge stub, so the server's language is invisible to Claude Code, Codex and OpenCode.

Keep file-path arguments relative to the selected working folder in your CLI's own interface — the host process runs with that folder as its cwd. The bridge gives the agent your stdout, your stderr and your exit code (framed over the host socket and written back to the sandboxed command's own streams), so put error messages on stderr and exit non-zero on failure. An MCP server's stderr stays in the app's log.
