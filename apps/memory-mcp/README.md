# Memory MCP

A standalone, local stdio MCP server providing long-term memory for coding agents. It exposes seven `memory_*` tools and the `memory_protocol` prompt. Connect it separately alongside Vulcanus or any other MCP server.

## Run

From this directory, use `uv run memory-mcp`. From elsewhere, use an absolute project path:

```sh
uv run --project /absolute/path/to/apps/memory-mcp memory-mcp
```

The project resolves its shared redaction package from `../../packages/vulcanus-redact`, so retain that package in the monorepo. Configure the command and arguments above as a stdio MCP server in your client.

The server uses the existing `~/.local/share/vulcanus/memory.db` by default (under `XDG_DATA_HOME` when set). Set `VULCANUS_MEMORY_DB` or pass `--memory-db` to choose another file. The embedding and redaction models are downloaded on first use and run locally.

## Options

- `--memory-db PATH`: SQLite database path; overrides `VULCANUS_MEMORY_DB`.
- `--no-embeddings`: keyword-only recall without downloading the embedding model.
- `--project PATH`: select the project scope by canonical repository identity (or canonical folder outside Git); never inferred from the server's working directory.
- `--project-scope SCOPE`: explicitly override the project scope, including an existing legacy scope such as `project:old-name`.
- `--startup-context`: print bounded, scoped, untrusted past memories and exit without starting MCP or creating a missing database.
- `--core-chars N`: maximum characters of startup memories in connection instructions or startup output; `0` disables them (default `1500`).
- `--auto-sweep`: automatically archive faded memories once per day; archiving is reversible.

When a project is selected, saves default to that project; explicitly use `scope: "user"` for global facts. Reads default to user plus the selected project, or user alone without one. Other scopes remain explicitly accessible.

See the [memory guide](docs/memory.md) for tools, behavior, redaction and evaluation, and the [memory protocol](docs/memory-protocol.md) for the instructions sent to clients.
