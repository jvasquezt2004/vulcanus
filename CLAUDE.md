# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Vulcanus is the forge for coding agents (Claude Code, Codex, OpenCode): a desktop app (chat + live folder board) that keeps local model tools attached to each run. The MCP servers and CLIs run locally — models are downloaded from Hugging Face on first use and never bundled in the repo.

## Commands

There is no lint or formatter configured (no ruff/mypy/ESLint/SwiftLint); do not invent one. Builds and tests are per project.

Python (uv, Python 3.13 — uv fetches the interpreter):

```bash
# any app under apps/ or packages/, e.g. the model server
cd apps/mcp
uv sync
uv run pytest                                   # full suite
uv run pytest tests/test_tools_text_a.py -q     # one file
uv run pytest tests/test_tools_image.py::test_analyze_photo -q   # one test
```

The same pattern applies to `packages/mcp-toolkit`, `apps/memory-mcp`, `apps/charts-mcp`, `apps/media-mcp`. `apps/mcp` has known failing tests — faces_detect / eye / moderator / swimwear / image fixtures — that fail identically on a clean checkout (9 failures) — don't chase them as regressions.

Bun/TypeScript (workspace root `package.json`):

```bash
cd packages/vulcanus-kit   # or packages/vulcanus-ort, or apps/gateway
bun test                   # bun tests
bunx tsc --noEmit          # typecheck
```

Desktop (Windows/Linux, Rust/Tauri):

```bash
cd apps/vulcanus-ui
bun install
bun run typecheck     # tsc
bun run test          # cargo test (protocol, persistence, filesystem, streaming)
```

Desktop (macOS, Swift):

```bash
cd apps/vulcanus-macos/VulcanusKit
swift test            # VULCANUS_LIVE=1 enables checks that talk to installed CLIs
```

Builds: Linux installers via `bun run build` in `apps/vulcanus-ui`; macOS app via the Xcode project (`open apps/vulcanus-macos/Vulcanus.xcodeproj`) or `xcodebuild -scheme Vulcanus ...`. No release/publish tooling beyond that.

UI preview without Tauri: `bun run dev:web` in `apps/vulcanus-ui` (synthetic mock bridge; production builds exclude it).

## Architecture

**Repo layout**

```
apps/
  mcp/          Python package `vulcanus` — 15 local audio/video/image/text models
  memory/       Bun/TS memory server (`vulcanus-memory` — the preferred port; SQLite, FTS5, MiniLM embeddings, entity graph)
  memory-mcp/   Python long-term memory MCP server (SQLite, embeddings, entity graph) — the fallback for the Bun port
  charts/      Bun/TS charts CLI (`vulcanus-charts`) — Vega-Lite HTML + resvg PNG; the preferred port
  charts-mcp/  Python charts fallback (`vulcanus-charts` via uv when the Bun port is unavailable)
  media-mcp/    Media model MCP/CLI (background removal)
  gateway/      Bun/TS searchable MCP gateway — vulcanus-gateway (lazy spawn, static catalogs)
  vulcanus-ui/  Rust/Tauri desktop app (Windows & Linux): React chat, folder board, viewers
  vulcanus-macos/  Native SwiftUI desktop app (macOS 15+), same features, ported backend
packages/
  mcp-toolkit/      Shared Python Tool framework + standalone searchable gateway
  vulcanus-kit/     Shared TS toolkit used by the Bun gateway (search/catalog/config)
  vulcanus-ort/     Shared TS lazy ONNX embeddings helper (optional; lazy-loaded)
  vulcanus-redact/  Shared redaction model (ported Python ports of Desert Ant Labs models)
skills/          Skill folders (SKILL.md + optional resources) shown to agents
docs/            adding-a-cli.md, adding-an-mcp-server.md, architecture-migration.md
```

**The one big idea: routing.** Agents are sandboxed (Linux: bubblewrap/pasta; macOS: Seatbelt via `sandbox-exec`) and run Claude/Codex/OpenCode with auto-approved tool use inside the user's folder. MCP servers and CLI capabilities run **on the host** (not in the sandbox) through a stdio bridge managed by the app's host supervisor. Enabled, available **non-memory** capabilities are routed through one internal gateway: the agent calls `search_tools` with the request, gets matching tool schemas, then `call_tool` to execute. The desktop prefers `vulcanus-gateway` (Bun/TS) — built or bundled on PATH, or discovered in a dev checkout — and falls back to the Python `mcp-gateway` (checkout via `uv`, or on PATH). The `memory` capability stays direct (its 7 tools, `memory_protocol` prompt and startup context must not be hidden): the desktop prefers the Bun port — `vulcanus-memory` on PATH, then a dev checkout via `bun` — and falls back to the Python `memory-mcp` (checkout via `uv`, or on PATH). Disabled capabilities are not connected. The desktop discovers capabilities from manifests in `apps/*/vulcanus-{capability,mcp}.json` and generates a private temporary gateway config per turn — nothing is written to the host agent config.

**The toolkit (packages/mcp-toolkit).** Servers start from `Tool[Args, Result]` subclasses (pydantic models define schemas + validation; args validation is shared between CLI and MCP). `run_server(name, tools, instructions=...)` serves MCP stdio; it is also the same-program CLI (`<server> list`, `<server> <tool> --help`, `<tool> --flag`). The standalone `mcp-gateway` (with `[mcp,gateway]` extras) fronts other servers via a config file (`--config`, or `MCP_LAZY_CONFIG`): `<server>__<tool>` namespacing, toolkit servers expose `mcp-toolkit://catalog`, ordinary servers via `tools/list`, and search fuses pure-Python BM25 with optional embeddings (`intfloat/multilingual-e5-small`, lazy-loaded in the background, `--no-embeddings` for keyword-only). Modes: `dynamic` (older protocols), `proxy` (modern, 2026-07-28+), `both` (default). Idle models are dropped after `VULCANUS_IDLE_UNLOAD_SECONDS` (default 600). A `catalog` subcommand (`<server> catalog`) emits the same document the `mcp-toolkit://catalog` resource serves — the Bun gateway reads it from the manifest's `"catalog"` field to boot without spawning Python.

**The Bun gateway (apps/gateway + packages/vulcanus-kit + packages/vulcanus-ort).** `vulcanus-gateway` is the default router: it loads committed/cached catalogs at boot (zero downstream spawns), lazy-spawns downstreams in parallel on first use, disk-caches catalogs, and serves `search_tools`/`call_tool` over MCP 2026-07-28 (`--mode` supports `dynamic`/`proxy`/`both`). Embeddings are optional and lazy-loaded from `packages/vulcanus-ort` (pinned `intfloat/multilingual-e5-small`, 384-dim, mean-pooled + normalized); failures degrade to BM25-only. `packages/vulcanus-kit` holds the shared TS tool/catalog/search/config helpers.

**Desktop apps.** Both desktop apps do the same thing (chat + live folder board + capabilities/skills + sandbox + host supervisor) and share chat transcripts/settings. `apps/vulcanus-ui` is the Tauri app (React in `src/mainview`, Rust in `src-tauri/`: harness, sandbox, host bridge, SQLite store, skills, workspace). `apps/vulcanus-macos` is the SwiftUI app (`VulcanusKit/Sources/VulcanusCore` mirrors the Rust host). Development discovery runs them from a checkout via `uv run --project <repo>/...`; packaged builds install `uv tool install`-style and bundle pinned `uv`. On macOS the Tauri app does not run agents; on Windows there is no confinement.

**Adding capabilities.** CLI capabilities follow `docs/adding-a-cli.md`; MCP servers follow `docs/adding-an-mcp-server.md` (including `catalog.json` conventions and desktop manifest rules). Skills live in `skills/` and are auto-discovered; each folder needs a valid SKILL.md (name must match folder, 1–64 lowercase hyphenated ASCII). Desktop entry points exist in both desktop apps — a new capability needs the manifest (and, for Python, the `mcp-toolkit[mcp]` dep + `uv run` discovery support).

## Working notes

- **Model tools in `apps/mcp`** are heavy: first call downloads weights from Hugging Face (up to ~640 MB) and loads a model from disk. `Tool.setup()` loads once, `teardown()` drops after the idle TTL. Keep new tools lazy so `charts list`/`--help` stay fast (charts-mcp uses `lazy.py` to defer pandas/plotly/scipy/statsmodels imports).
- **No dependencies in the shared toolkit beyond pydantic** (base). Heavy/embedding deps are extras (`mcp`, `gateway`). Keep the split: base = `pydantic`, `[mcp]` = mcp SDK/httpx2, `[gateway]` = fastembed+numpy.
- **The architecture migration** (`docs/architecture-migration.md`): Phase 0 (Python diet), Phase 1 (Bun `vulcanus-gateway`), Phase 2 (`vulcanus-memory`) and Phase 3 (`vulcanus-charts` — Bun port of the charts CLI) are done. Phases 4+ plan the warm supervisor, modular installer and non-Python capabilities. Keep `mcp-toolkit` changes compatible with both the Python gateway and the TS port; do not add Bun/TS gateway code against the old design.
- Products and design live in `PRODUCT.md` / `DESIGN.md` (one product, two clients; slate/paper/ink visual system). The `skills/` directory and `docs/` are user-facing documentation — keep them in sync with code changes.
