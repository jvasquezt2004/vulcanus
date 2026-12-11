# Memory

`vulcanus-memory` is a standalone, local stdio MCP server that gives coding agents long-term memory. It exposes seven
`memory_*` tools and the `memory_protocol` prompt. Connect it separately alongside Vulcanus or any other MCP server.
The desktop apps connect it directly (not through the tool gateway), so its tools, protocol and startup context are
always visible.

It replaced the Python `memory-mcp`, which has been removed. The database format is the same, so a `memory.db` the
Python server wrote opens unchanged (`test/roundtrip.test.ts` and `test/startup.test.ts` check one it recorded).

## Run

From a checkout, after `bun install` at the repository root:

```sh
bun /absolute/path/to/apps/memory/src/index.ts
```

or `vulcanus-memory` once installed (the release archives and the Homebrew tap install it). Configure the command as a
stdio MCP server in your client.

`memory_recall(redact=true)` runs Desert Ant Labs' Redact model through their JavaScript SDK by calling
`vulcanus-models redact-texts`. Each memory's text, entity names and links go to the model as separate pieces on stdin
(it is most accurate on clean text), and a placeholder stands for the same value everywhere in the answer. The server
looks for it under `VULCANUS_MODELS_DIR`, then on PATH, then as this checkout's `apps/models` (run with `bun`). The
model runs on darwin-arm64, linux-x64 and linux-arm64. Where it is unavailable, redacted recall returns an error and no
memories. Set `DESERT_ANT_API_KEY` to attribute the SDK's license events (the desktop passes the key from the Vulcanus
capability's settings).

The server uses `~/.local/share/vulcanus/memory.db` by default (under `XDG_DATA_HOME` when set). Set
`VULCANUS_MEMORY_DB` or pass `--memory-db` to choose another file. The embedding model is downloaded on first use and
runs locally.

## Options

- `--memory-db PATH`: SQLite database path; overrides `VULCANUS_MEMORY_DB`.
- `--no-embeddings`: keyword-only recall without downloading the embedding model.
- `--project PATH`: select the project scope by canonical repository identity (or canonical folder outside Git); never inferred from the server's working directory.
- `--project-scope SCOPE`: explicitly override the project scope, including an existing legacy scope such as `project:old-name`.
- `--startup-context`: print bounded, scoped, untrusted past memories and exit without starting MCP or creating a missing database.
- `--core-chars N`: maximum characters of startup memories in connection instructions or startup output; `0` disables them (default `1500`).
- `--auto-sweep`: automatically archive faded memories once per day; archiving is reversible.

When a project is selected, saves default to that project; explicitly use `scope: "user"` for global facts. Reads
default to user plus the selected project, or user alone without one. Other scopes remain explicitly accessible.

See the [memory guide](docs/memory.md) for tools, behavior, redaction and evaluation, and the
[memory protocol](docs/memory-protocol.md) for the instructions sent to clients.

## Develop

```sh
bun test                     # store, tools, protocol, recall, redaction, startup, stdio
bunx tsc --noEmit
bun evals/memory-eval.ts --list   # agent-behaviour eval through opencode (see the guide)
```
