# MCP toolkit

A reusable Python framework for MCP tools: define a tool once and serve it over MCP and as a command line. A server
begins with `search_tools` and `call_tool`; on older MCP protocols search can also expose matching tools dynamically.
It publishes its tools as a catalog, so the desktop's gateway (`vulcanus-gateway`) can index and call them.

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

## Search and modes

`run_server` needs the `mcp` extra; add the `gateway` extra for search by meaning:

```toml
dependencies = ["mcp-toolkit[mcp,gateway]", "pydantic>=2.14.2"]
```

Tool names are namespaced by the server's name (`weather__convert_temperature`). For protocols before 2026-07-28,
`--mode dynamic` adds search results to the client tool list, `--mode proxy` uses `call_tool`, and `--mode both`
(default) supports either. Dynamic exposure depends on the client's support for tool-list changes. The window holds
at most `--max-loaded` tools, evicting least recently used tools; search keeps all matches in its response and
identifies which can be called directly and which require `call_tool`. Higher-ranked results take priority when a
search exceeds the window. For MCP 2026-07-28 and later, all modes use a stable discovery list of `search_tools` and
`call_tool`; call discovered tools using `call_tool`.

`--top-k` sets how many tools a search returns; `--no-embeddings` uses keyword search without downloading the
embedding model.

Search fuses keywords (BM25 over each tool's name, description and parameters) with meaning (embeddings of its name
and description). The embedding model is `intfloat/multilingual-e5-small`, so a request can be in the user's
language, not only English. It is a 470 MB download and takes up to about 0.8 GB of memory once loaded. It is loaded
in the background when a client lists the tools or searches, not at startup, so a server sitting behind a gateway
never loads it; without the `gateway` extra, or until the model is ready, search uses keywords alone.

## Behind a gateway

A toolkit server serves its tools, with their original schemas, at the MCP resource `mcp-toolkit://catalog`, and
`<server> catalog` prints the same document. [`vulcanus-gateway`](../../apps/gateway/README.md) reads it to index the
hidden tools without loading them, and calls them through the server's own `call_tool` (so a tool has both
namespaces, `weather__weather__convert_temperature`). To combine several servers behind one search, use that
gateway; a toolkit server serves only its own tools.

The desktop places every enabled, available capability except memory behind `vulcanus-gateway` automatically; see
the [MCP development guide](../../docs/adding-an-mcp-server.md#make-it-a-desktop-capability) for the manifest, and a
static `catalog.json` that lets the gateway start without spawning the server.

## Develop

```sh
uv sync
uv run pytest      # the command line, search, and a real server over MCP (modes, window, catalog)
```
