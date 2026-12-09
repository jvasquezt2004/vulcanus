# MCP toolkit

A reusable Python framework for MCP tools and a searchable stdio gateway. A server begins with `search_tools` and `call_tool`; on older MCP protocols search can also expose matching tools dynamically. It can combine its own tools with other MCP servers.

## Build a server

For a complete project layout, `pyproject.toml`, registration and client setup, see the
[MCP development guide](../../docs/adding-an-mcp-server.md).

Add the local package to your project's `pyproject.toml`:

```toml
[project]
dependencies = ["mcp-toolkit", "pydantic>=2.14.2"]

[tool.uv.sources]
mcp-toolkit = { path = "../../packages/mcp-toolkit", editable = true }
```

Adjust the relative path for the consuming project. Define argument and result models, subclass `Tool`, and pass tool instances to `run_server`:

```python
from pydantic import BaseModel, Field
from mcp_toolkit import Tool, run_server

class ConvertArgs(BaseModel):
    celsius: float = Field(description="Temperature in Celsius")

class ConvertResult(BaseModel):
    fahrenheit: float

class ConvertTemperature(Tool[ConvertArgs, ConvertResult]):
    name = "convert_temperature"
    description = "Convert a temperature from Celsius to Fahrenheit."

    def run(self, args: ConvertArgs) -> ConvertResult:
        return ConvertResult(fahrenheit=args.celsius * 9 / 5 + 32)

if __name__ == "__main__":
    run_server("weather", [ConvertTemperature()])
```

`setup()` is optional and runs once before the first invocation; `run()` receives validated arguments. Set `heavy = True` to serialize heavy tool calls in that process. Tools can use `report_progress(done, total, message)` during execution. `run_server` accepts optional `argv` and `instructions` arguments.

## Command line

A server built with `run_server` is also a command line for its tools. With no command it serves MCP; with one it runs it and exits:

```sh
weather list                                          # the tools, one line each
weather convert_temperature --help                    # one flag per argument
weather convert_temperature --celsius 21              # the result, as one line of JSON
weather convert_temperature --json '{"celsius": 21}'  # or every argument as one object
```

Flags are derived from the argument model (`audio_file` becomes `--audio-file`, a boolean becomes `--flag`/`--no-flag`, a list takes several values) and validated by it. Exit code 0 means done, 1 that the tool failed, 2 that it was called wrongly; the reason and any `report_progress` messages go to stderr. `run_server(..., commands={"name": ("what it does", function)})` adds commands of the server's own next to its tools.

Use it for batches and pipelines from a shell. Each command is a new process, so nothing a running server keeps between calls (a loaded model, a cached result) is reused.

For a CLI-only entry point, call `run_cli(name, tools, sys.argv[1:])` and exit with its returned status. Empty arguments and `--help` print CLI help. See the [CLI capability guide](../../docs/adding-a-cli.md) to connect it to the desktop and add a skill.

## Standalone gateway

The standalone `mcp-gateway` command needs both the `mcp` and the `gateway` extras (plus `mcp-toolkit` itself):

```sh
uv sync --project <repo>/packages/mcp-toolkit --extra mcp --extra gateway
```

Create a configuration file with local stdio and/or streamable HTTP servers:

```json
{
  "mcpServers": {
    "weather": { "command": "python", "args": ["/path/to/weather.py", "--no-embeddings"] },
    "notes": { "url": "https://example.com/mcp" }
  }
}
```

Run the gateway as an MCP stdio server, or configure the same command in an MCP client:

```sh
uv run --project /absolute/path/to/packages/mcp-toolkit --extra mcp --extra gateway mcp-gateway --config /absolute/path/to/servers.json
```

An embedded server created with `run_server` accepts the same `--config` option. Server names namespace the exposed tool names (`weather__...`). Ordinary MCP servers are discovered through `tools/list`; toolkit servers expose `mcp-toolkit://catalog` so another toolkit gateway can discover their hidden tools without loading them first. Names reflect each gateway layer. Catalog visibility is not an authorization mechanism: only connect servers whose tools the client is permitted to use.

For protocols before 2026-07-28, `--mode dynamic` adds search results to the client tool list, `--mode proxy` uses `call_tool`, and `--mode both` (default) supports either. Dynamic exposure depends on the client's support for tool-list changes. The window holds at most `--max-loaded` tools, evicting least recently used tools; search keeps all matches in its response and identifies which can be called directly and which require `call_tool`. Higher-ranked results take priority when a search exceeds the window.

For MCP 2026-07-28 and later, all modes use a stable discovery list of `search_tools` and `call_tool`. Search does not change that list or send tool-list notifications; call discovered tools using `call_tool`. Actual downstream catalog changes can update discovery descriptions and generate change notifications. Nested toolkit gateways route hidden tools through the downstream gateway's `call_tool`.

`--top-k`, `--max-loaded`, and `--connect-timeout` tune the gateway; `--no-embeddings` uses keyword search without downloading the embedding model.

Search fuses keywords (BM25 over each tool's name, description and parameters) with meaning (embeddings of its name and description). The embedding model is `intfloat/multilingual-e5-small`, so a request can be in the user's language, not only English. It is a 470 MB download and takes up to about 0.8 GB of memory once loaded. It is loaded in the background when a client lists the tools or searches, not at startup, so a toolkit server sitting behind another gateway never loads it; until it is ready, search uses keywords alone. The config path may also be supplied through `MCP_LAZY_CONFIG`.

A gateway does not automatically relay downstream server instructions or prompts. Connect the memory MCP directly when its always-visible tools and memory protocol are needed.

## Desktop integration

Vulcanus Desktop automatically places enabled, available non-memory capabilities behind one internal
`mcp-gateway --mode proxy`. The model uses `search_tools` with the request to retrieve relevant schemas,
then `call_tool` to execute. Downstream processes still start for catalog discovery; this is model-driven
discovery, not automatic prompt preselection or lazy server startup. Disabled capabilities are excluded.
Enabled capability ID `memory` remains directly connected with its seven tools, instructions,
`memory_protocol` prompt and existing startup context. Ordinary SDK servers are wrapped by the desktop
too, even though they remain direct when manually registered in an external client.

Capability manifests keep their existing schema; no router manifest or flag is needed. Generated gateway
configs are private temporary files outside the workspace. Codex restarts only when logical capability
configuration changes, not each turn or when a temporary filename changes.

In a checkout, the desktop resolves the gateway as
`uv run --project <repo>/packages/mcp-toolkit --extra mcp --extra gateway mcp-gateway`; prepare it with
`uv sync --project packages/mcp-toolkit --extra mcp --extra gateway` from the repository root. For a packaged desktop, also run
`uv tool install "./packages/mcp-toolkit[mcp,gateway]"` so `mcp-gateway` is on the login `PATH`.
Installing it only as another server's `--with` dependency does not guarantee its console script is linked.

For comparison, [LiteLLM's tool-search documentation](https://docs.litellm.ai/docs/mcp_tool_search)
describes the same model-driven search/execute distinction, while its
[semantic filter](https://docs.litellm.ai/docs/mcp_semantic_filter) selects tools at the request layer.
The desktop reuses this toolkit; it does not require LiteLLM or an external indexing service.

## Develop

```sh
uv sync
uv run pytest
```
