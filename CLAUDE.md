# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Vulcanus is the forge for coding agents (Claude Code, Codex, OpenCode): a desktop app (chat + live folder board) that keeps local model tools attached to each run. The MCP servers and CLIs run locally — models are downloaded from Hugging Face on first use and never bundled in the repo. The model tools (`apps/models`) run Desert Ant Labs' models through their official JavaScript SDK (`@desert-ant-labs/*`).

## Commands

There is no lint or formatter configured (no ruff/mypy/ESLint/SwiftLint); do not invent one. Builds and tests are per project.

Python (uv, Python 3.13 — uv fetches the interpreter); only the toolkit for writing Python tools/servers is Python now:

```bash
cd packages/mcp-toolkit
uv sync --extra mcp --extra gateway
uv run pytest                                   # full suite
uv run pytest tests/test_search.py -q           # one file
```

Bun/TypeScript (workspace root `package.json`):

```bash
bun install                # once, at the repo root (workspace)
cd packages/vulcanus-kit   # or packages/vulcanus-ort, apps/gateway, apps/memory, apps/charts, apps/models, apps/ffmpef, apps/image-processing
bun test                   # bun tests
bunx tsc --noEmit          # typecheck
```

`apps/models`: `bun test` needs no downloads; `VULCANUS_LIVE_MODELS=1 bun test test/live.test.ts` runs every tool against the real models (~1.3 GB). After changing a tool's schema run `bun run catalog` (a test checks the committed `catalog.json`).

Desktop (Linux, Rust/Tauri):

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
  models/       Bun/TS model server `vulcanus-models` (id `vulcanus`) — 17 audio/image/text tools over the Desert Ant Labs JS SDK; one worker process per model
  memory/       Bun/TS memory server (`vulcanus-memory`; SQLite, FTS5, MiniLM embeddings, entity graph; reads Python-era memory.db files unchanged)
  charts/      Bun/TS charts CLI (`vulcanus-charts`) — Vega-Lite HTML + resvg PNG (3D scatter as a raw Vega spec)
  ffmpef/       Bun/TS video and audio editing CLI (`vulcanus-ffmpef`) over a bundled ffmpeg
  image-processing/  Bun/TS image CLI (`vulcanus-image-processing`): background removal (Eraser on ONNX Runtime)
  gateway/      Bun/TS searchable MCP gateway — vulcanus-gateway (lazy spawn, static catalogs)
  vulcanus-ui/  Rust/Tauri desktop app (Linux): React chat, folder board, viewers
  vulcanus-macos/  Native SwiftUI desktop app (macOS 15+), same features, ported backend
packages/
  mcp-toolkit/      Shared Python Tool framework (MCP server + CLI for Python tools)
  vulcanus-kit/     Shared TS toolkit used by the Bun gateway (search/catalog/config)
  vulcanus-ort/     Shared TS lazy ONNX embeddings helper (optional; lazy-loaded)
skills/          Skill folders (SKILL.md + optional resources) shown to agents
scripts/release/ package.ts (per-platform capability archives) + formulas.ts (Homebrew tap); run by .github/workflows/release.yml
docs/            adding-a-skill.md, adding-a-cli.md, adding-an-mcp-server.md, architecture-migration.md
```

**The one big idea: routing.** Agents are sandboxed (Linux: bubblewrap/pasta; macOS: Seatbelt via `sandbox-exec`) and run Claude/Codex/OpenCode with auto-approved tool use inside the user's folder. MCP servers and CLI capabilities run **on the host** (not in the sandbox) through a stdio bridge managed by the app's host supervisor. Enabled, available **non-memory** capabilities are routed through one internal gateway: the agent calls `search_tools` with the request, gets matching tool schemas, then `call_tool` to execute. The router is `vulcanus-gateway` (Bun/TS) — on PATH, bundled with the app (single file + pinned `bun`), or run from a dev checkout with `bun`; there is no Python fallback (it was removed: without `bun` no built-in capability runs either). The `memory` capability stays direct (its 7 tools, `memory_protocol` prompt and startup context must not be hidden): the desktop runs `vulcanus-memory` on PATH, or a dev checkout via `bun`. Disabled capabilities are not connected. The desktop discovers capabilities from manifests in `apps/*/vulcanus-{capability,mcp}.json` and generates a private temporary gateway config per turn — nothing is written to the host agent config.

**The toolkit (packages/mcp-toolkit).** Servers start from `Tool[Args, Result]` subclasses (pydantic models define schemas + validation; args validation is shared between CLI and MCP). `run_server(name, tools, instructions=...)` serves MCP stdio; it is also the same-program CLI (`<server> list`, `<server> <tool> --help`, `<tool> --flag`). A toolkit server serves only its own tools (`<server>__<tool>`) behind `search_tools`/`call_tool` and publishes them at `mcp-toolkit://catalog`, which `vulcanus-gateway` indexes; search fuses pure-Python BM25 with optional embeddings (`[gateway]` extra: `intfloat/multilingual-e5-small`, lazy-loaded in the background, `--no-embeddings` for keyword-only). The standalone Python `mcp-gateway` and `run_server --config` fronting were removed. Modes: `dynamic` (older protocols), `proxy` (modern, 2026-07-28+), `both` (default). Idle models are dropped after `VULCANUS_IDLE_UNLOAD_SECONDS` (default 600). A `catalog` subcommand (`<server> catalog`) emits the same document the `mcp-toolkit://catalog` resource serves — the Bun gateway reads it from the manifest's `"catalog"` field to boot without spawning the server.

**The Bun gateway (apps/gateway + packages/vulcanus-kit + packages/vulcanus-ort).** `vulcanus-gateway` is the default router: it loads committed/cached catalogs at boot (zero downstream spawns), lazy-spawns downstreams in parallel on first use, disk-caches catalogs, and serves `search_tools`/`call_tool` over MCP 2026-07-28 (`--mode` supports `dynamic`/`proxy`/`both`). Embeddings are optional and lazy-loaded from `packages/vulcanus-ort` (pinned `intfloat/multilingual-e5-small`, 384-dim, mean-pooled + normalized); failures degrade to BM25-only. `packages/vulcanus-kit` holds the shared TS tool/catalog/search/config helpers.

**Desktop apps.** Both desktop apps do the same thing (chat + live folder board + capabilities/skills + sandbox + host supervisor) and share chat transcripts/settings. `apps/vulcanus-ui` is the Tauri app (React in `src/mainview`, Rust in `src-tauri/`: harness, sandbox, host bridge, SQLite store, skills, workspace). `apps/vulcanus-macos` is the SwiftUI app (`VulcanusKit/Sources/VulcanusCore` mirrors the Rust host). Development discovery runs Bun capabilities from a checkout with `bun` and Python capabilities with `uv run --project <repo>/...`; packaged builds bundle a pinned `bun` and `uv`. On macOS the Tauri app does not run agents. Windows is not supported. OpenCode must be 2.4 or newer (`mcp.servers` config, `disabled: true`).

**Adding capabilities.** A skill with a CLI or bundled scripts (and where their libraries come from) follows `docs/adding-a-skill.md`; CLI capabilities follow `docs/adding-a-cli.md`; MCP servers follow `docs/adding-an-mcp-server.md` (including `catalog.json` conventions and desktop manifest rules). Skills live in `skills/` and are auto-discovered; each folder needs a valid SKILL.md (name must match folder, 1–64 lowercase hyphenated ASCII). Desktop entry points exist in both desktop apps — a new capability needs the manifest (and, for Python, the `mcp-toolkit[mcp]` dep + `uv run` discovery support).

## Working notes

- **Desert Ant models run only through their SDK.** Every Desert Ant Labs model (including `Redact`) goes through `@desert-ant-labs/*` in `apps/models`; do not port or re-implement one (or its regex/validator layers) elsewhere. `memory_recall(redact=true)` calls `vulcanus-models redact-texts` (`apps/memory/src/redact.ts`) (each memory's text, entities and links are redacted as separate pieces on stdin, with placeholders shared across the answer; the model is far less accurate on the formatted listing) and fails closed without it; memory manifests set `"settingsFrom": ["vulcanus"]` so the desktop passes it `DESERT_ANT_API_KEY`.
- **Model tools in `apps/models`** are heavy: first call downloads weights (up to ~640 MB) and loads a native model. Each model runs in its own worker process (`src/worker.ts` via `src/pool.ts`): the SDK's native dylibs cannot share a process, cancellation kills the worker, and idle workers stop after `VULCANUS_IDLE_UNLOAD_SECONDS`. Only darwin-arm64 / linux-x64 / linux-arm64 have native builds (manifest `platforms`); the Python `apps/mcp` was retired. Non-WAV audio goes through `ffmpeg`. `DESERT_ANT_API_KEY` (desktop: Capabilities settings → manifest `settings` → `capabilityEnv`) attributes the SDK's license events.
- **No dependencies in the shared toolkit beyond pydantic** (base). Heavy/embedding deps are extras (`mcp`, `gateway`). Keep the split: base = `pydantic`, `[mcp]` = mcp SDK, `[gateway]` = fastembed+numpy (embedding search in a server's own `search_tools`).
- **The architecture migration** (`docs/architecture-migration.md`): Phases 0–5 are done (gateway, memory, charts, models on the Desert Ant SDK, warm supervisor, bundled bun, release CI + Homebrew tap); the desktop one-click installer is not. The algo/math/ml CLIs of Phase 5 were removed (unfinished), `media-mcp` was ported to the Bun `apps/image-processing`, and the Python `memory-mcp` and `charts-mcp` fallbacks were removed once the Bun ports covered everything they did. `apps/memory/test/fixtures/python/` holds a `memory.db` the Python port wrote, with its export and startup output: the Bun memory must keep opening it and printing the same bytes.
- **Warm host processes**: the router and memory are registered `warm` with the host supervisor (Rust `host.rs`, Swift `Host/WarmProcess.swift`) and survive between turns; servers behind them must accept a repeated `initialize`. `VULCANUS_WARM_SECONDS=0` turns it off. Keep both implementations in step (same id rewriting, including the `_meta` subscription id of MCP 2026-07-28 listen streams, line framing, key).
- **ONNX Runtime telemetry**: it writes a device ID and an event database into the user's home unless `ORT_DISABLE_TELEMETRY=1` is in the environment when the process starts (Bun's `process.env` assignment does not reach it). Both supervisors set it for every host process (Rust `host::HOST_ENV`, Swift `HostSupervisor.hostEnvironment`); a standalone CLI that loads ONNX Runtime restarts itself with it (`apps/image-processing/src/index.ts`).
- **The host bridge** (`Vulcanus __bridge <socket> <id>`, Rust `host::bridge`, Swift `HostSupervisor.bridge`) asks for a framed connection: stdout, stderr and the exit status arrive as `[channel][u32 length][payload]` frames (1, 2, 3), so agents see a CLI's errors and exit code. Both apps implement the same frames.
- **Manifest fields** `bun`, `platforms`, `settings`, `settingsFrom` (see `docs/adding-an-mcp-server.md`) are implemented in both desktops (`harness/mcp.rs`, `Capabilities/Capabilities.swift`); settings values live in `settings.json` under `capabilityEnv`. Keep the toolkit's `mcp-toolkit://catalog` and `call_tool` contract compatible with `vulcanus-gateway` (`apps/gateway/test/gateway.test.ts` runs a real Python toolkit server behind it).
- Products and design live in `PRODUCT.md` / `DESIGN.md` (one product, two clients; slate/paper/ink visual system). The `skills/` directory and `docs/` are user-facing documentation — keep them in sync with code changes.
