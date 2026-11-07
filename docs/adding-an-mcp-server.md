# Adding an MCP server

This guide creates an independent Python MCP project that uses the shared [MCP toolkit](../packages/mcp-toolkit/README.md) for tool schemas, search, execution and dynamic loading. The example summarizes numbers using Python's standard library; a real project can add its own machine-learning dependencies and tools.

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

The two `__init__.py` files can be empty. Use a different project or package name if appropriate; a Python package name uses underscores instead of hyphens.

## 2. Declare the shared dependency

In `apps/ml-mcp/pyproject.toml`:

```toml
[project]
name = "ml-mcp"
version = "0.1.0"
requires-python = ">=3.13"
dependencies = [
    "mcp-toolkit",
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

Add project-specific libraries to this project's dependencies, not the shared toolkit. The source path is relative to `pyproject.toml`; adjust it if the project lives elsewhere. The editable source makes toolkit changes immediately available to the project during development.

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

If a tool needs a model, implement `setup()` to load it on the first call; it runs once per tool instance. `heavy = True` serializes heavy tool calls within the server process. For progress notifications, call `mcp_toolkit.report_progress(done, total, message)` from `run`.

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

Add future tool instances to the `tools` list. To add a tool to an **existing** server instead, create its `Tool` subclass in that project's tool package and register it in the existing list—for Vulcanus, that list is [`LOCAL_TOOLS`](../apps/mcp/src/vulcanus/mcp/tools/registry.py).

From the repository root:

```sh
uv sync --project apps/ml-mcp
uv run --project apps/ml-mcp ml-mcp
```

The server communicates over MCP stdio. An MCP client normally starts it; running it directly waits for a client. Add `--no-embeddings` to use keyword-only search without downloading the embedding model.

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

The desktop discovers these manifests under `apps/*` without a server-specific integration. The ID must be unique and stable: it is used for the saved on/off preference and the harness server name. The name and description appear in **Capabilities**. New capabilities are enabled by default. The switch affects the next agent turn, not a turn already running.

During development, the desktop uses `uv run --project` for a project with a `pyproject.toml`; otherwise it looks for the command on `PATH`. Desktop builds include the manifests present at build time, but not the server executables or their dependencies. Install each server separately for a packaged app.

For an already packaged desktop, place a JSON manifest in the `capabilities/` directory beside its `settings.json` in Electrobun's `Utils.paths.userData` directory, and install the command on `PATH`; use **Refresh** in Capability settings. This directory is specific to the app's installation/channel. User manifests take precedence over repository and bundled manifests with the same ID. Only add manifests for commands you trust: enabled capabilities are started by the selected agent.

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

The server initially exposes `search_tools` and `call_tool`. Searching for “summarize numeric data” finds `ml__summarize_values`. With MCP 2026-07-28 and later, call it through `call_tool` regardless of gateway mode. With earlier protocols, direct availability also depends on the gateway mode, the loaded-tool window, and the client's support for tool-list changes; search reports which results are currently direct. To call through the proxy, use:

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

## 6. Optional: search several servers through one gateway

To search both Vulcanus and the new server, save this as `servers.json`, replacing the paths:

```json
{
  "mcpServers": {
    "vulcanus": {
      "command": "uv",
      "args": ["run", "--project", "/absolute/path/to/vulcanus/apps/mcp", "vulcanus"]
    },
    "ml": {
      "command": "uv",
      "args": ["run", "--project", "/absolute/path/to/vulcanus/apps/ml-mcp", "ml-mcp"]
    }
  }
}
```

Configure your MCP client to start the standalone gateway:

```sh
uv run --project /absolute/path/to/vulcanus/packages/mcp-toolkit \
  mcp-gateway --config /absolute/path/to/servers.json
```

The gateway discovers ordinary MCP tools and hidden tools from toolkit-based servers. Each layer adds its server namespace: the example tool becomes `ml__ml__summarize_values` through this gateway. Configure `memory-mcp` separately if its always-visible tools and protocol are needed; the gateway does not automatically relay downstream instructions or prompts.

The shared toolkit's [README](../packages/mcp-toolkit/README.md) documents gateway modes, tool progress and additional options.
