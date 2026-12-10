# Adding an MCP server

For independent file operations or a scriptable library environment, see [adding a CLI capability](adding-a-cli.md). The desktop supports both interfaces; only MCP capabilities go through the search gateway.

Choose the native interface your server exposes when registered directly in an external MCP client:

| Server style | What the client sees | Use this guide |
|---|---|---|
| Searchable gateway | `search_tools` and `call_tool`; older protocols can also expose search results dynamically | Sections 1–6: the shared [MCP toolkit](../packages/mcp-toolkit/README.md) |
| Direct MCP, like memory | Your actual tools immediately, with no search or execution proxy | [Section 7: direct tools without a gateway](#7-direct-tools-without-a-gateway-like-memory) |

Both styles use the same desktop capability manifest, with no router flag or extra infrastructure capability. The server implementation decides its native interface when manually registered in an external client. The desktop instead routes all enabled, available capabilities except ID `memory` through a shared search gateway. The examples summarize numbers using Python's standard library; a real project can add its own dependencies and tools.

## 1. Create the project

Place a new project under `apps/`:

```text
apps/
  ml-mcp/
    pyproject.toml
    src/
      ml_mcp/
        __init__.py
        main.py
        tools/
          __init__.py
          summarize.py
packages/
  mcp-toolkit/
```

The two `__init__.py` files can be empty. If you rename the project, update the `src/` package directory, imports and `[project.scripts]` entry together; Python package names use underscores instead of hyphens.

## 2. Declare the shared dependency

In `apps/ml-mcp/pyproject.toml`:

```toml
[project]
name = "ml-mcp"
version = "0.1.0"
requires-python = ">=3.13"
dependencies = [
    "mcp-toolkit[mcp]",
    "pydantic>=2.14.2",
]

[project.scripts]
ml-mcp = "ml_mcp.main:main"

[tool.uv.sources]
mcp-toolkit = { path = "../../packages/mcp-toolkit", editable = true }

[build-system]
requires = ["uv_build>=0.13.5,<0.14.0"]
build-backend = "uv_build"
```

Add project-specific libraries to this project's dependencies, not the shared toolkit. The source path is relative to `pyproject.toml`; adjust it if the project lives elsewhere. The editable source makes toolkit changes immediately available during development, but does not embed the toolkit in a distributed wheel. Install the shared dependency separately when distributing outside this checkout.

## 3. Define a tool

In `apps/ml-mcp/src/ml_mcp/tools/summarize.py`:

```python
from statistics import mean

from mcp_toolkit import Tool
from pydantic import BaseModel, Field


class SummarizeArgs(BaseModel):
    values: list[float] = Field(
        min_length=1,
        description="Numeric values to summarize.",
    )


class SummarizeResult(BaseModel):
    count: int
    minimum: float
    maximum: float
    mean: float


class SummarizeValues(Tool[SummarizeArgs, SummarizeResult]):
    name = "summarize_values"
    description = "Calculate the count, minimum, maximum, and mean of numeric values."

    def run(self, args: SummarizeArgs) -> SummarizeResult:
        return SummarizeResult(
            count=len(args.values),
            minimum=min(args.values),
            maximum=max(args.values),
            mean=mean(args.values),
        )
```

The toolkit derives MCP schemas from the Pydantic models and validates arguments before calling `run`. Descriptions should say what the tool does and describe its parameters so search can find it.

If a tool needs a model, implement synchronous `setup()` to load it on the first call; successful setup runs once per tool instance, while failed setup can be retried. `setup()` and `run()` execute in a worker thread. `heavy = True` serializes heavy tool calls within the server process. For progress notifications requested by a client, call `mcp_toolkit.report_progress(done, total, message)` from `run`.

## 4. Register tools and start the server

In `apps/ml-mcp/src/ml_mcp/main.py`:

```python
from mcp_toolkit import run_server

from .tools.summarize import SummarizeValues


def main() -> None:
    run_server(
        name="ml",
        tools=[SummarizeValues()],
        instructions="Tools for analyzing and working with datasets.",
    )


if __name__ == "__main__":
    main()
```

Add future tool instances to the `tools` list. To add a tool to an **existing** Python server instead, create its `Tool` subclass in that project's tool package and register it in the existing list. The Vulcanus model tools are a Bun server: add a `ModelTool` to `TOOLS` in [`apps/models/src/tools.ts`](../apps/models/src/tools.ts), then regenerate its catalog with `bun run catalog`.

From the repository root:

```sh
uv sync --project apps/ml-mcp
uv run --project apps/ml-mcp ml-mcp
```

The server communicates over MCP stdio. An MCP client normally starts it; running it directly waits for a client. The same program also runs one tool and exits when given a command: `uv run --project apps/ml-mcp ml-mcp list`, then `ml-mcp summarize_values --values 3 6 9` (see the [toolkit's command line](../packages/mcp-toolkit/README.md#command-line)). Keep stdout exclusively for MCP traffic and send diagnostics to stderr. Add `--no-embeddings` to use keyword-only search without downloading the embedding model.

### Make it a desktop capability

Add `apps/ml-mcp/vulcanus-mcp.json`:

```json
{
  "id": "ml",
  "name": "Data analysis",
  "description": "Summarize and analyze datasets.",
  "command": "ml-mcp"
}
```

The desktop discovers these manifests under `apps/*` without a server-specific integration. The ID must be unique and stable: it is used for the saved on/off preference and the downstream gateway namespace, not an individual outer harness server key (except direct `memory`). The name and description appear in **Capabilities**. New capabilities are enabled by default. The switch affects the next agent turn, not a turn already running.

The desktop connects enabled, available non-memory servers behind one internal gateway (`vulcanus-gateway`, preferring a built/bundled or checkout-discovered one → the Python `mcp-gateway` as the fallback). The model searches with the request using `search_tools`, receives relevant schemas, then invokes `call_tool`. Disabled capabilities are excluded. Enabled ID `memory` stays direct with its seven tools, instructions, `memory_protocol` prompt and existing startup context. Codex restarts only when logical capability configuration changes, not on every turn or temporary config filename change. Generated private gateway configs live outside the workspace.

With the Bun gateway, servers whose manifest declares a static `catalog` boot without a Python spawn: the gateway reads the file and lazy-spawns the server only when `call_tool` targets it. Add it to a manifest:

```json
{
  "id": "ml",
  "name": "Data analysis",
  "description": "Summarize and analyze datasets.",
  "command": "ml-mcp",
  "catalog": "catalog.json"
}
```

The `catalog` path is resolved against the project directory (or absolute). Generate the file from the server — the toolkit emits the same document the `mcp-toolkit://catalog` resource serves — and commit it next to `vulcanus-mcp.json`:

```sh
uv run --project apps/ml-mcp ml-mcp catalog --file catalog.json
```

The path must match the manifest's `catalog` field. Its envelope says how the gateway calls the tools, and must match what the server really serves: `{"version": 1, "usesCatalog": true, "tools": [...]}` for toolkit servers (tools namespaced `<server>__<tool>`, every call goes through the server's own `call_tool`), and `{"version": 1, "usesCatalog": false, "tools": [...]}` for a server whose `tools/list` serves the tools themselves, under the same plain names — the Bun model server (`apps/models`, `bun run catalog`) is one. A mismatch boots fine but every call fails. If the file is missing or unusable, the gateway logs a fallback and discovers the catalog live — behavior is unchanged.

During development, the desktop uses `uv run --project` for a project with a `pyproject.toml`; otherwise it looks for the command on `PATH`. It resolves the shared gateway with `uv run --project <repo>/packages/mcp-toolkit mcp-gateway` in a checkout; `uv sync --project packages/mcp-toolkit` prepares that project. Desktop builds include the manifests present at build time and, on supported Linux architectures, checksum-pinned uv—not server executables or their dependencies. Install each server separately for a packaged app, and run `uv tool install ./packages/mcp-toolkit` from the repository root to put `mcp-gateway` on the login `PATH`. Installing the toolkit only through another server's `--with` dependency does not guarantee its console scripts are linked.

For an already packaged desktop, place a JSON manifest in the `capabilities/` directory beside its `settings.json`, and install the command on `PATH`; use **Refresh** in Capability settings. On Linux, the desktop uses `$XDG_DATA_HOME/dev.vulcanus.ui/capabilities/` (normally `~/.local/share/dev.vulcanus.ui/capabilities/`). User manifests take precedence over repository and bundled manifests with the same ID. Only add manifests for commands you trust: enabled capabilities are started by the selected agent.

On macOS and Linux, the server runs **on the host**: the desktop registers its real launch command with the host supervisor, and the sandboxed harness talks to it through a small stdio bridge over a private Unix socket. The server therefore gets the user's real environment, PATH, uv configuration and installed extras (`uv sync --extra mlx` works), and its files do not need to be readable from inside the sandbox. Only add manifests for commands you trust. A manifest can set `"runtime": "sandbox"` to keep the old in-sandbox behavior for a dependency-free tool; without it, host execution is the default. On Windows there is no native sandbox and the direct command is used.

The harness itself stays confined (see the [desktop sandbox guide](../README.md#linux-harness-sandbox)): agent-written scripts run in its shell and private Python runtime. Startup-context commands use the same host path as their server. Generated gateway configs stay outside the workspace. This does not sandbox external MCP clients.

## 5. Connect an MCP client

In an MCP client that accepts `mcpServers` configuration, use absolute paths:

```json
{
  "mcpServers": {
    "ml": {
      "command": "uv",
      "args": ["run", "--project", "/absolute/path/to/vulcanus/apps/ml-mcp", "ml-mcp"]
    }
  }
}
```

The server initially exposes `search_tools` and `call_tool`. Searching for “summarize numeric data” finds `ml__summarize_values`; the `run_server(name="ml", ...)` argument supplies that namespace. With MCP 2026-07-28 and later, call it through `call_tool` regardless of gateway mode. With earlier protocols, direct availability also depends on the gateway mode, the loaded-tool window, and the client's support for tool-list changes; search reports which results are currently direct. Pass this **arguments object to the gateway's `call_tool` tool**, not as a complete MCP request:

```json
{
  "name": "ml__summarize_values",
  "arguments": { "values": [3, 6, 9] }
}
```

The result has count `3`, minimum `3`, maximum `9` and mean `6`. The default mode supports direct and proxy calls on earlier protocols; see the [toolkit options](../packages/mcp-toolkit/README.md#standalone-gateway) for compatibility and other modes.

### Choosing a gateway mode

Use the default `--mode both` when the client reliably refreshes its tool list: on older MCP protocols it supports both direct calls to loaded tools and `call_tool`. For clients that do not refresh reliably, use `--mode proxy` so every discovered tool is called through `call_tool`:

```sh
uv run --project apps/ml-mcp ml-mcp --mode proxy
```

When an MCP client starts the server, put `--mode` and `proxy` **after** `ml-mcp` in its `args`. For the standalone gateway, pass the option after `mcp-gateway`. On MCP 2026-07-28 and later, every mode uses the stable proxy interface; changing `--mode` does not enable dynamic exposure.

On earlier protocols, `--max-loaded` limits the dynamically exposed tools, not the conversation history, tool outputs, other MCP servers, or the client's entire context window. It has no effect on the visible list in proxy mode or on MCP 2026-07-28 and later. Client handling of tool-list changes and model context varies, so check the client and measure token use before changing the limit.

None of these gateway modes creates an always-visible direct server or removes `search_tools`/`call_tool`. For that architecture, use section 7 instead.

## 6. Optional: search several servers through one gateway

To search both Vulcanus and the new server, save this as `servers.json`, replacing the paths:

```json
{
  "mcpServers": {
    "vulcanus": {
      "command": "bun",
      "args": ["run", "/absolute/path/to/vulcanus/apps/models/src/index.ts"],
      "catalog": "/absolute/path/to/vulcanus/apps/models/catalog.json"
    },
    "ml": {
      "command": "uv",
      "args": ["run", "--project", "/absolute/path/to/vulcanus/apps/ml-mcp", "ml-mcp"]
    }
  }
}
```

Configure your MCP client to start the standalone gateway — the Bun one (reads `catalog`, so nothing spawns until a call), or the Python toolkit's with the same config:

```sh
bun run /absolute/path/to/vulcanus/apps/gateway/src/index.ts --config /absolute/path/to/servers.json
uv run --project /absolute/path/to/vulcanus/packages/mcp-toolkit \
  mcp-gateway --config /absolute/path/to/servers.json
```

A server entry may carry `"env": {"KEY": "value"}`; MCP stdio clients pass a child only a minimal environment, so put API keys there.

The gateway discovers ordinary MCP tools and hidden tools from toolkit-based servers. Each layer adds its server namespace: the example tool becomes `ml__ml__summarize_values` through this gateway. Configure `memory-mcp` separately if its always-visible tools and protocol are needed; the gateway does not automatically relay downstream instructions or prompts.

The shared toolkit's [README](../packages/mcp-toolkit/README.md) documents gateway modes, tool progress and additional options.

## 7. Direct tools without a gateway, like memory

Use this route when an external client should receive every tool definition immediately. It does **not** use `mcp_toolkit.run_server`, require a search call first, or expose an execution-proxy tool. Gateway `--mode` options are unrelated to this server implementation. Desktop registration is different: only capability ID `memory` bypasses the shared gateway.

The existing [memory server](../apps/memory-mcp/src/memory_mcp/main.py) implements this with the SDK's lower-level `Server` callbacks, plus its own instructions and prompt. A new, smaller server can use the same SDK's higher-level `MCPServer` API.

### Create an independent project

Create this layout; `__init__.py` can be empty:

```text
apps/
  stats-mcp/
    pyproject.toml
    vulcanus-mcp.json
    src/
      stats_mcp/
        __init__.py
        main.py
```

In `apps/stats-mcp/pyproject.toml`:

```toml
[project]
name = "stats-mcp"
version = "0.1.0"
requires-python = ">=3.13"
dependencies = [
    "mcp>=2.3.0,<3",
    "pydantic>=2.14.2",
]

[project.scripts]
stats-mcp = "stats_mcp.main:main"

[build-system]
requires = ["uv_build>=0.13.5,<0.14.0"]
build-backend = "uv_build"
```

No `mcp-toolkit`, embedding dependency, or `[tool.uv.sources]` entry is needed for this example. The SDK version matters: in MCP Python SDK v2, use `MCPServer`, not the removed `mcp.server.fastmcp.FastMCP` import from v1 tutorials. See the [SDK migration guide](https://py.sdk.modelcontextprotocol.io/migration/#fastmcp-renamed-to-mcpserver).

### Register and serve ordinary tools

In `apps/stats-mcp/src/stats_mcp/main.py`:

```python
from statistics import mean
from typing import Annotated

from mcp.server import MCPServer
from pydantic import BaseModel, Field


server = MCPServer(
    "stats-mcp",
    instructions="Use summarize_values to summarize a non-empty list of numbers.",
)


class SummarizeResult(BaseModel):
    count: int
    minimum: float
    maximum: float
    mean: float


@server.tool()
def summarize_values(
    values: Annotated[
        list[float],
        Field(min_length=1, description="Numeric values to summarize."),
    ],
) -> SummarizeResult:
    """Calculate the count, minimum, maximum, and mean of numeric values."""
    return SummarizeResult(
        count=len(values),
        minimum=min(values),
        maximum=max(values),
        mean=mean(values),
    )


def main() -> None:
    server.run(transport="stdio")


if __name__ == "__main__":
    main()
```

The SDK derives input/output schemas, validates inputs, and serializes the result. `tools/list` contains `summarize_values` as soon as the client connects. The wire tool name is the function name here, **not** `stats__summarize_values`; a client may add its own display prefix.

`instructions` are sent during connection setup. If the server needs reusable MCP prompts, register them with `@server.prompt()`; memory's [protocol](../apps/memory-mcp/docs/memory-protocol.md) is a reference, not a dependency of a direct server. The client decides how to use instructions and prompts.

From the repository root:

```sh
uv sync --project apps/stats-mcp
uv run --project apps/stats-mcp stats-mcp
```

As with the gateway, the second command waits for an MCP client on stdio. Do not add toolkit flags such as `--no-embeddings` or `--mode proxy`: this server does not parse them.

### Connect it directly

Register a **separate server entry** alongside Vulcanus or other servers in the client's `mcpServers` configuration:

```json
{
  "mcpServers": {
    "stats": {
      "command": "uv",
      "args": ["run", "--project", "/absolute/path/to/vulcanus/apps/stats-mcp", "stats-mcp"]
    }
  }
}
```

The MCP `tools/call` **params object** is:

```json
{
  "name": "summarize_values",
  "arguments": { "values": [3, 6, 9] }
}
```

The result has count `3`, minimum `3`, maximum `9` and mean `6`. No `search_tools` or gateway `call_tool` invocation is involved; `tools/call` is the standard MCP protocol method, not an extra tool.

When manually registering servers in an external client, do not put this server behind `mcp-gateway` if its tools must stay always visible: the outer gateway would expose its own search/proxy interface again. Likewise, connect memory separately to retain its instructions and `memory_protocol` prompt; a gateway does not automatically relay them. The desktop handles the memory bypass automatically when memory is enabled.

### Make the SDK server a desktop capability

In `apps/stats-mcp/vulcanus-mcp.json`:

```json
{
  "id": "stats",
  "name": "Statistics",
  "description": "Numeric summary tools.",
  "command": "stats-mcp"
}
```

Use **Refresh** in Capability settings and keep **Statistics** enabled. The desktop automatically wraps this non-memory capability in the shared search gateway: the harness sees `search_tools` and `call_tool`, and search finds `stats__summarize_values`. Its native direct interface remains unchanged when manually registered in an external client. The same manifest schema, development, packaged-install and user-manifest rules from [section 4](#make-it-a-desktop-capability) apply.

Do not copy memory-specific fields unless your executable implements their contracts:

- `runtime`: `"host"` (default, recommended) runs the server on the host through the bridge; `"sandbox"` keeps it inside the harness sandbox for a dependency-free tool.
- `extras`: optional list of uv extras to install for a Python project, for example `["mlx"]`. Passed as `--extra <name>` to the host `uv run`, so platform markers in `pyproject.toml` decide what is actually installed.
- `args`: fixed argv appended to the launched command, useful for non-Python servers (`"command": "bun"`, `"args": ["run", "./src/index.ts"]`). `./` and `../` entries resolve against the capability's project directory.
- `overrideEnv`: optional name of an environment variable containing the project directory, used instead of the discovered project path. This is not a tool-exposure mode.
- `projectArgs`: optional argument prefix followed by the selected working directory. For example, `["--project"]` appends `--project /selected/workspace`; only add it if your server accepts that flag. This is separate from uv's own `--project` option.
- `bun`: a Bun entry relative to the project (`"src/index.ts"`). When `command` is not on PATH, the desktop runs `bun run <project>/dist/index.js` if a build exists, otherwise this entry; `args` are appended. Use it for Bun/TS servers instead of hard-coding `bun` as the command. [`apps/models`](../apps/models/vulcanus-mcp.json) is an example.
- `platforms`: the `<os>-<arch>` pairs the server runs on (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `windows-x64`). Elsewhere the capability shows as unavailable with a reason, instead of failing at its first call. Leave it out for portable servers.
- `settings`: values the user sets in **Capabilities** settings, passed to the server as environment variables, for example an API key: `[{"key": "DESERT_ANT_API_KEY", "label": "API key", "help": "Where to get one.", "secret": true}]`. Keys are upper snake case; `secret` masks the field. Only declared keys reach the server; values are stored in the desktop's `settings.json` (owner-only) under `capabilityEnv`, go into the host launch, the router config's per-server `env` and direct harness configs, and a changed value restarts the session's servers on the next turn.
- `settingsFrom`: ids of other capabilities whose `settings` values this server also receives (only the keys they declare; its own values win), for a server that calls another capability. The memory manifests use `["vulcanus"]`, so redaction through `vulcanus-models` carries the user's `DESERT_ANT_API_KEY`.
- `startupContext: true`: on a new agent session, the desktop separately runs the launch command with `--startup-context` (on the host for host capabilities, inside the sandbox for `runtime: "sandbox"`), expects bounded stdout context and a successful exit, then injects it as untrusted past data. It does not make tools direct or relay MCP prompts. Leave it unset for this example.

To distribute this independent example as an installed command, run `uv tool install ./apps/stats-mcp` from the repository root. For a desktop already packaged without its manifest, also install a user capability manifest as described in section 4, then **Refresh**.

### Verify the direct interface

In an external MCP client with the direct configuration above (not the desktop gateway), check that:

1. `tools/list` immediately includes `summarize_values` and does not include `search_tools` or `call_tool`.
2. Calling `summarize_values` with `{"values": [3, 6, 9]}` returns the summary above.
3. Calling it with `{"values": []}` returns a tool validation error rather than calling `min`/`max` on an empty list.
4. The server instructions arrive during connection setup. Merely seeing a capability marked available only confirms launch-command resolution, not a successful MCP handshake or tool call.
