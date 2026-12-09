# Phase 1 Plan — Bun workspace foundation + `vulcanus-gateway`

**Status:** plan, not started. Implemented step by step; each step is independently verifiable. When a step is done, check its box in the Definition of Done below, then commit.

**Goal:** Replace the Python `mcp-gateway` (packages/mcp-toolkit) with a Bun/TypeScript `vulcanus-gateway` that loads static/cached catalogs, spawns downstream servers lazily, and speaks MCP 2026-07-28 — while keeping the Python gateway as the fallback during transition.

---

## 0. Phase 0 — verified complete (as of this plan)

Verified against the working tree (Phase 0 changes are intentionally uncommitted):

| Check | Result |
|---|---|
| `packages/mcp-toolkit` | 30/30 tests pass; base deps = pydantic only; `bm25/numba/llvmlite` gone (search.py is pure-Python) |
| `apps/charts-mcp` | 53/53 pass; `charts list` = ~0.235 s |
| `apps/media-mcp` | 46/46 pass |
| `apps/memory-mcp` | 93/93 pass |
| `apps/mcp` | 251 pass, 9 fail — all 9 fail identically on a clean checkout (confirmed by stash + re-run): 5 moderator reference mismatches, 2 image-detector `Invalid signature_key: faces_detect`, 1 `docs/models/eye.md` example, 1 eye beach-photo. These are pre-existing. |
| Parallel downstream connect | `asyncio.gather` in `packages/mcp-toolkit/src/mcp_toolkit/main.py` |
| Idle model eviction | `Tool.teardown()` + per-app cache clears, `VULCANUS_IDLE_UNLOAD_SECONDS` (default 600) |

Notes:
- The architecture-migration.md Phase 0 section understates the pre-existing failures ("2 faces_detect + 1 eye" vs actual 9) and the `apps/mcp` venv size (claims 236 MB; measures 392 MB here, no `mlx` extra synced). Both should be corrected when Phase 1 completes.
- **Important discovery:** the live Python gateway serves apps/mcp tools double-namespaced. The inner server's catalog resource serves `vulcanus__transcribe_audio`; the outer gateway namespaces it again → `vulcanus__vulcanus__transcribe_audio`. The static catalog must reproduce this exactly or agents break mid-migration.

---

## Architecture decisions (locked)

1. **MCP SDK:** TypeScript clients use `@modelcontextprotocol/server` + `@modelcontextprotocol/client` **v2** (2026-07-28-era line), `serveStdio` on the server side, `versionNegotiation: { mode: 'auto' }` for downstream connections. If v2's stdio API or legacy-era dynamic mode fights back in step 2, fall back to v1 `@modelcontextprotocol/sdk` with the 2026-07-28 opt-in — same contract. Report the choice, don't push.
2. **Static catalog format** (the key design): the `catalog` subcommand emits **exactly what the server serves today** — the JSON of the `mcp-toolkit://catalog` resource (namespaced `<server>__<tool>`, camelCase keys). The Bun gateway reads it and namespaces it with the config key — mechanically identical to the live path, parity by construction. Phase 1 ships static catalogs for `apps/mcp` and `apps/media-mcp` only; everything else uses live discovery.
   - *Deviation (implemented in step 5):* the file is a version envelope `{"version": 1, "usesCatalog": true, "tools": [...]}` rather than a bare array. The tools payload IS the live resource's exact JSON (same entries, same bytes), but a bare array cannot say that the server serves `call_tool` — without it the Bun gateway would call the toolkit servers' inner tools directly, bypassing the wrapper that routes calls. The envelope preserves the resource's content and forwards the toolkit-ness the resource does not encode.
3. **Config schema extension:** per-server optional `"catalog": "<absolute path>"` in the router config. Desktop writes it from the manifest's new optional `catalog` field. Gateway ignores a missing file gracefully (falls back to parallel live connect).
4. **Lazy spawn semantics:** at startup, load static/cached catalogs (no processes), then for servers with neither, connect in parallel (`Promise.allSettled`) and write a disk cache. First `call_tool` for a cached/static server spawns the downstream then — nothing spawns at startup.
5. **Embeddings:** `packages/vulcanus-ort` — lazy, CPU-only ONNX Runtime (`onnxruntime-node`), HF-cached model (`intfloat/multilingual-e5-small`, pinned revision), loaded in the background only after `tools/list`/`search_tools` — same fusion as the Python `HybridSearch` (BM25 + embeddings via RRF, `RRF_K=60`). Graceful BM25-only degradation. MLX/CoreML provider: Phase 2+ optimization.

---

## Deliverables

### A. `packages/vulcanus-kit`

Shared TypeScript framework (no CLI/Tool contract yet — lands with charts in Phase 3):

| File | Responsibility |
|---|---|
| `config.ts` | Parse router config (`mcpServers`, `disabled`/`enabled` filtering, optional `catalog`), same validation as Python `config.py` |
| `catalog.ts` | `slug`, `json_type`, `Entry` (name/params/text/summary/short/exposed), `Catalog` (64-char cap, collision dedup, `index_text`) — ported from `catalog.py` |
| `search.ts` | `tokens` / `keywords` / `BM25` / `ranks` / RRF fusion / `HybridSearch` — ported from `search.py` |
| `downstream.ts` | Static/cached catalog load; parallel live connect with disk cache (`<data_dir>/cache/catalogs/<id>.json`, key = hash of command+args+env+url + artifact mtime); lazy spawn; direct-vs-toolkit call routing; `tools/list_changed` listening (modern subscriptions/listen + legacy unsolicited) |
| `bootstrap.ts` | MCP server bootstrap: `tools/list` (global tools + dynamic window), `call_tool`, `mcp-toolkit://catalog` resource, subscriptions routed via `serveStdio` |
| `index.ts` | Exports |

### B. `apps/gateway` — `vulcanus-gateway`

Bun/TS MCP server.

| File | Responsibility |
|---|---|
| `package.json` | bin → `src/index.ts`; `bun build` → `dist/index.js`; zero runtime deps beyond the MCP SDK + zod |
| `src/index.ts` | argv parsing (`--config/--mode/--top-k/--max-loaded/--no-embeddings/--connect-timeout/--cache-dir`), stdio run |
| `src/gateway.ts` | `Gateway`: session state + shared legacy window, instructions, global tools `search_tools`/`call_tool`, `--mode` handling, `rebuild()`, change notifications |

### C. `packages/vulcanus-ort`

- `ort.ts` — lazy loader (background, after `tools/list`/`search_tools`), HF cache dir (`VULCANUS_CACHE_DIR`, revision-pinned), returns `null` → BM25-only on any failure.

### D. Python static catalogs + `catalog` subcommand

- New `<server> catalog` command in the toolkit's `run_cli` (builds catalog entries through the exact same `Catalog`/`LocalSource` code path as the live `mcp-toolkit://catalog` resource) — uniform across apps, no per-app code
- `apps/mcp/main.py`: bypass `start_mlx_setup()` for the `catalog` subcommand (no MLX conversion)
- Committed `catalog.json` for `apps/mcp` and `apps/media-mcp` + freshness tests (re-emit, compare) so files can't drift from the registry

### E. Desktop wiring (Tauri `apps/vulcanus-ui/src-tauri/src/harness/mcp.rs` + macOS `apps/vulcanus-macos/VulcanusKit/Sources/VulcanusCore/Capabilities/Capabilities.swift`)

- New manifest field `"catalog": "catalog.json"` (path relative to project dir) → desktop writes `"catalog": "<abs path>"` into the per-turn router config
- New manifest field + router launch preference order:
  1. `vulcanus-gateway` on PATH (bundled/Homebrew)
  2. Dev checkout: `bun` on PATH + `apps/gateway` found by walking up → `bun run <abs>/src/index.ts` (or `dist/index.js` if present)
  3. Existing Python fallbacks (`uv run --project packages/mcp-toolkit mcp-gateway`, then PATH `mcp-gateway`)
- Sandbox grant (Tauri): bun binary + gateway project dir (+ `node_modules`) must be readable — extend `runtime_paths()` the way it grants `packages/` today
- Module-level test updates in both desktops + a new route-preference test

---

## Sequencing (each step independently verifiable)

1. **vulcanus-kit skeleton** — config/catalog/search ports + `bun test` (BM25 parity, RRF fusion)
2. **apps/gateway core** — static catalog loading, global tools, modes, stdio server; integration tests against fixture servers (one ordinary stdio MCP server, one toolkit-style server with `mcp-toolkit://catalog` + `call_tool` wrapper)
3. **Lazy spawn + parallel uncached + disk cache + catalog resource + subscriptions/listen** — invariant test: static catalog → zero downstream processes after `tools/list`; exactly one spawn on first `call_tool`; test catalog resource contents + nested-gateway parity (`<outer>__<inner>__<tool>`)
4. **vulcanus-ort** — lazy embeddings + fusion parity (stub embedder for unit tests; real model load as opt-in smoke test)
5. **Python catalog subcommand + static catalog.json ×2** + freshness tests in both apps
6. **Desktop wiring** (Tauri + macOS) + tests
7. **Verification & docs** — benchmarks + doc updates

---

## Verification (Phase 1 gates, plus what we add)

- Port `test_gateway_integration.py` (search/call in proxy+dynamic modes, modern/legacy, window eviction, subscription refresh, nested gateway) and `test_search.py` to `bun test`
- Lazy-spawn invariant as an automated test; plus a documented manual step: Claude Code turn with `apps/mcp` enabled → **no Python spawn until `call_tool` hits `vulcanus__*`**
- Bundle size <1 MB (`bun build`), startup <25 ms, idle RSS <30 MB (measured, recorded in the migration doc).
- Measured: bundle **0.79 MB** raw / 218 KB gzip (`--external vulcanus-ort --minify`); startup ~30 ms cold (bun spawn floor ~12 ms + ~18 ms gateway logic — target <25 ms not met); idle RSS ~47.6 MB (target <30 MB not met).
- Python fallback preserved: all existing Python suites (`mcp-toolkit`, `apps/mcp`, `apps/media-mcp`, `apps/memory-mcp`, `apps/charts-mcp`) and desktop tests (`cargo test`, `swift test`) pass with the new preference order
- Update `docs/architecture-migration.md`: mark Phase 1 done with actual measurements; fix the Phase 0 notes (failure count, venv size) while there

## Risks / decisions needing attention

1. **SDK v2 vs v1** for `@modelcontextprotocol/server` — committed to v2 in the plan; fall back to v1 and report if v2 fights in step 2
2. **onnxruntime-node availability** — embeddings strictly optional; BM25 remains correct without it. If the model can't be downloaded in this environment, the ONNX path stays code-complete but untested-live (BM25 tests still run)
3. **node_modules in the sandbox** — dev `bun run <project>/src/index.ts` needs `apps/gateway` + `node_modules` readable by the sandbox. If that complicates the Linux sandbox path, the fallback is committing `dist/index.js` (zero-dependency bundle). Implementer's choice; flag it
4. **Static-catalog trust** — the static file is a snapshot; freshness tests guard drift, but a stale file + a changed tool won't be detected by the gateway at load time. Accepted for Phase 1 (same tradeoff as the Python gateway between refresh and use)

## Explicitly NOT in Phase 1

Warm sessions across turns (Phase 4), `memory` port (Phase 2), charts (Phase 3), bundled bun runtime + modular installer + Homebrew (Phase 4), Homebrew formulas, and the `Tool`/`CLI` contract in vulcanus-kit (lands with charts in Phase 3).

## Definition of done

- [x] Step 1: kit skeleton + bun tests green (search/catalog parity) — 22 tests, tsc clean (2026-11-29)
- [x] Step 2: gateway core + fixture integration tests green (proxy/dynamic/both, modern/legacy)
- [x] Step 3: lazy spawn verified (zero spawns at startup; one spawn per target server); nested-gateway parity verified; catalog resource + subscriptions/listen green
- [x] Step 4: `vulcanus-ort` lazy embeddings + fusion (BM25-degradation tested)
- [x] Step 5: `catalog` subcommand + committed `apps/mcp/catalog.json` + `apps/media-mcp/catalog.json` + freshness tests green
- [x] Step 6: desktop wiring (Tauri + macOS) + route-preference tests green; Python fallback intact
- [x] Step 7: benchmarks recorded; `docs/architecture-migration.md` updated; CLAUDE.md files/reference in sync if needed
