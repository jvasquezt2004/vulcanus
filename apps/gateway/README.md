# Gateway

`vulcanus-gateway` is a searchable MCP gateway: it fronts other MCP servers and offers an agent two tools,
`search_tools` (find tools for a request, with their schemas) and `call_tool` (run one by name), instead of every
tool definition up front. The desktop apps put every enabled capability except memory behind it, and bundle it
with a pinned `bun`; you can also run it for any MCP client.

## Run

```sh
vulcanus-gateway --config /absolute/path/to/servers.json          # installed (release archive or Homebrew)
bun /absolute/path/to/vulcanus/apps/gateway/src/index.ts --config /absolute/path/to/servers.json   # from a checkout
```

The config uses the usual `mcpServers` format, with local stdio and/or streamable HTTP servers:

```json
{
  "mcpServers": {
    "vulcanus": {
      "command": "bun",
      "args": ["run", "/absolute/path/to/vulcanus/apps/models/src/index.ts"],
      "catalog": "/absolute/path/to/vulcanus/apps/models/catalog.json",
      "env": { "DESERT_ANT_API_KEY": "..." }
    },
    "weather": { "command": "uv", "args": ["run", "--project", "/path/to/weather", "weather"] },
    "notes": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ..." } }
  }
}
```

`"disabled": true` (or `"enabled": false`) skips a server. MCP stdio clients pass a child only a minimal
environment, so put API keys in `env`. `catalog` is optional: a static `catalog.json` (resolved against the config
file's folder) lets the gateway start without spawning that server, which then starts on its first call. Without
one, the gateway discovers the server's tools when it starts, and caches the catalog on disk so the next start
needs no spawn either.

Server names namespace the tools (`weather__forecast`). Ordinary MCP servers are discovered through `tools/list`.
Servers built with the Python [MCP toolkit](../../packages/mcp-toolkit/README.md) publish their hidden tools at
`mcp-toolkit://catalog`; the gateway indexes them from there and calls them through the server's own `call_tool`,
so a toolkit tool gets both namespaces (`weather__weather__forecast`). Catalog visibility is not an authorization
mechanism: only connect servers whose tools the client may use.

## Options

- `--config <file>`: the servers to front (default: `$MCP_LAZY_CONFIG`).
- `--mode both | dynamic | proxy` (default `both`): for protocols before 2026-07-28, `dynamic` adds search results
  to the client's tool list (the client must support tool-list changes), `proxy` runs them only through
  `call_tool`, and `both` supports either. On MCP 2026-07-28 and later every mode keeps the stable pair
  `search_tools`/`call_tool`; call discovered tools with `call_tool`.
- `--top-k <n>`: how many tools a search returns by default (5).
- `--max-loaded <n>`: on older protocols, how many found tools stay in the client's list before the least
  recently used is dropped (30). Search still reports every match, and which ones need `call_tool`.
- `--no-embeddings`: keyword search only, with no model download.
- `--cache-dir <dir>`: where catalogs are cached (default `$XDG_DATA_HOME/vulcanus/cache`).
- `--models-dir <dir>`: where the embedding model is cached (default `$VULCANUS_CACHE_DIR`, else
  `<data home>/vulcanus/models`).

Search fuses keywords (BM25 over each tool's name, description and parameters) with meaning: embeddings from
`intfloat/multilingual-e5-small` through [`vulcanus-ort`](../../packages/vulcanus-ort), so a request can be in the
user's language. The model loads in the background after the first search; until then, or if it cannot load,
search uses keywords alone.

A downstream that announces a changed tool list is re-indexed, and clients are told (a `tools/list_changed`
notification, or the 2026-07-28 subscription). The gateway does not relay downstream server instructions or
prompts: connect the memory server directly to keep its always-visible tools and protocol.

## Develop

```sh
bun test           # live discovery, toolkit servers (TS stand-in and a real Python one), static and cached catalogs, modes
bunx tsc --noEmit
bun run build      # dist/index.js, the single file the desktops bundle
```
