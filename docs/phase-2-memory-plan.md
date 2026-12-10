# Phase 2 Plan — shared toolkit (kit v0.2) + `vulcanus-memory`

**Status:** plan, not started. Each step independently verifiable; each gets one commit and its box checked below.

**Goal:** Make the next Bun capability easy to integrate by extracting the direct-MCP server lifecycle into `packages/vulcanus-kit`, and use the memory port (`apps/memory`, `vulcanus-memory`) as the driver and test for it. Memory stays direct (never routed through `vulcanus-gateway`), keeps its exact 7-tool contract, and opens Python-created `memory.db` files losslessly.

---

## 0. Baseline: Phase 1 done (as of this plan)

- `packages/vulcanus-kit` (34 tests): `config` (zod router-config), `catalog` (`ToolDefinition`, `Entry`, `slug`, `json_type`, `Catalog`), `search` (`tokens`/`BM25`/`ranks`/`RRF`/`HybridSearch`), `static-catalog` (envelope `{version, usesCatalog, tools}`), `cache` (TTL disk cache) — the gateway's plumbing, all shared.
- `packages/vulcanus-ort` (8 tests): lazy lazy-loaded embedder (mean-pool + normalize), `--model`/`--revision` override options, memoized, `VULCANUS_CACHE_DIR`/`XDG_DATA_HOME` dir, `@huggingface/transformers` dynamic import, null → BM25.
- `apps/gateway` (16 tests): `src/index.ts` (argv + bootstrap), `gateway.ts`, `downstream.ts`, `server.ts` — all direct-MCP-direct-server code lives in the gateway.
- Both desktops prefer `vulcanus-gateway` then Python fallback (route-preference tests green).

Not in the kit today (the gap this phase closes):

| Gap | Why it blocks the next port |
|---|---|
| No shared stdio server bootstrap | Each direct MCP app would re-wire `@modelcontextprotocol/server` (list/call/prompts/structured content/instructions/error boundary) — `apps/gateway/src/server.ts` exists but is gateway-specific |
| No shared tool contract | 7 memory tools would hand-roll pydantic-style validation (TS: zod), the `definition` shape, the error boundary, `text_result`/structured-content helpers |
| No `--startup-context` plumbing | Memory's `--startup-context` runs a bounded non-MCP pass at CLI time; nothing shared owns that today |
| No prompt support | `memory_protocol` prompt is Phase 2's direct-MCP surface |

What is **intentionally not** in kit yet: the CLI/tool contract (`list`/`--help`/`<tool>` dispatch, `catalog` subcommand) — that lands with charts in Phase 3.

---

## Architecture decisions (locked)

1. **Kit v0.2 first, then port.** Step 1 extracts the direct-MCP lifecycle so apps/memory is a dogfood, not a duplicate. Do not write a second stdio bootstrap inside `apps/memory`.
2. **Direct tools, no search gating.** Memory's 7 tools stay always-visible and direct (exactly like Python today). Guidance already lives in `memory_protocol`.
3. **DB compatibility, code-level lossless.** Same SQLite file, same schema and meta keys, same `memories_fts` tokenizer (porter unicode61, remove_diacritics 2), same BLOB embedding layout (float32), same write semantics. Verified by create-with-Python → open-with-Bun → read-back-with-Python round-trip.
4. **Embeddings via `vulcanus-ort`**, parameterized per model (already supports `model`/`revision`). Memory needs `intfloat/all-MiniLM-L6-v2` (384-dim) pinned; the gateway keeps e5-small. One model per process is fine — memory and gateway are different processes.
5. **Redaction: deterministic port + neural delegation.** *(Superseded: both the Python port and the TypeScript deterministic port ran Redact outside Desert Ant Labs' SDK and were removed; memory now redacts through `vulcanus-models`. See `docs/architecture-migration.md`.)* Port the deterministic layer (regexes/spans/validators) to TS with a parity suite driven from the Python expectations. The ML neural pass (`vulcanus_redact`) stays Python/opt-in: `memory_recall(redact=true)` uses the deterministic pass first and adds neural when an installed `vulcanus-redact` helper is discoverable — same UX as today, no ONNX pipeline port in this phase.
6. **Python fallback.** `apps/memory-mcp` keeps working unchanged; the desktop route-preference order is `vulcanus-memory` (PATH) → dev checkout via `bun` → `memory-mcp` (Python, `uv`/PATH). Bun discovery walks `apps/*` the same way the gateway does.
7. **No catalog.json for memory.** Memory is direct and never routed; no static catalog needed. (The `catalog` subcommand remains for gateway-routed servers.)
8. **No `mcp-toolkit` changes.** Keep the Python toolkit untouched for the fallback.

---

## Deliverables

### A. `packages/vulcanus-kit` (kit v0.2)

| New module | Responsibility |
|---|---|
| `direct-server.ts` | `DirectServer` helper: register named tools (zod args + definition + text/structured `execute`), `--startup-context` mode, stdio serve via `@modelcontextprotocol/server`, prompt support, error boundary (`Invalid arguments for <tool>: …` — same message shape as today), text vs structured content, `no-init` invocation |
| `direct-tool.ts` | `DirectTool` contract: `name`/`description`/`argsInputSchema`/`execute`, same module shape the Python `GlobalTool` has |
| `startup.ts` | Bounded bounded non-MCP pass: print core block / startup context and exit, as `memory --startup-context` does today |
| `text.ts` | `textResult`/`invalidArguments` helpers (exact Python wording) |
| `meta.ts` | `meta`-table helpers (open, get, set) — shared by future stateful apps |

Plus tests. All future ports (memory now; anything MCP-direct later) import this instead of re-wiring the SDK.

### B. `apps/memory` — `vulcanus-memory`

| File | Responsibility |
|---|---|
| `package.json` | bin → `src/index.ts`; `bun run build` → `dist/index.js` (external ort) |
| `src/index.ts` | argv: `--memory-db` (env `VULCANUS_MEMORY_DB`, default `~/.local/share/vulcanus/memory.db`), `--no-embeddings`, `--core-chars` (default 1500), `--auto-sweep`, `--project`, `--project-scope`, `--startup-context` |
| `src/store.ts` | The memory engine: memories + entities + FTS5 + vectors + retention + sweeps + consolidation (port of `store.py`) |
| `src/embedder.ts` | MiniLM lazy embedder via `vulcanus-ort` (`all-MiniLM-L6-v2` pinned) |
| `src/tools/*.ts` | The 7 direct tools (remember / recall / update / forget / consolidate / explore / entity) |
| `src/protocol.ts` | `PROTOCOL` text, `core_block`, instruction builder (byte-identical to Python) |
| `src/project.ts` | Project scope selection (git common-dir + sha256, same output) |
| `src/redact.ts` | Deterministic redaction port + optional neural delegation |

### C. `packages/vulcanus-ort`
- `EmbedderOptions` already supports `model`/`revision` — add MiniLM defaults doc + a test pinning that a non-default model is memoized/loaded correctly (no behavior change needed).

### D. Desktop wiring (Tauri `harness/mcp.rs` + Swift `Capabilities.swift`)
- Launch preference order: `vulcanus-memory` on PATH (host mode: via bridge) → dev checkout via `bun` → `memory-mcp` Python fallback (checkout via `uv`, then PATH), exactly the shape Phase 1 wired for the gateway.
- `startupContext: true` manifest field unchanged; the Bun binary must accept `--startup-context` identically.
- Route-preference tests in both desktops (same pattern as the gateway tests).

---

## Sequencing (each step independently verifiable)

1. **kit v0.2** — direct-MCP lifecycle (`direct-server.ts`, `direct-tool.ts`, `startup.ts`, `text.ts`) + unit tests. Dogfood: a tiny fixture direct-MCP server test suite.
2. **apps/memory skeleton + store** — package structure, sqlite layer, exact schema/meta-key port, fixture-db round-trip test. No tools yet.
3. **Embeddings + recall** — generalize/`MiniLM` via ort; `_search` fusion parity (BM25-equivalent in TS, `VEC_MIN=0.25`, `RRF_K=60`, retention decay, `faded()`, entity neighbours), fixture rows.
4. **7 tools + prompt + startup-context** — the direct tools on kit v0.2, `PROTOCOL`/`core_block` byte-exact, `--startup-context` parity, `--project-scope`/`--project` parity.
5. **Deterministic redaction port** — validators/regex spans + parity suite (fixture-driven, same expectations as the Python suite), neural delegation optional.
6. **Desktop wiring** — Tauri + Swift, route-preference tests green.
7. **Verification & docs** — all bun tests green, memory eval suites preserved, benchmarks, `docs/architecture-migration.md` updated (mark Phase 2 done).

---

## Verification (Phase 2 gates)

- `bun test` green for kit v0.2 + `apps/memory`; tsc clean across packages.
- Memory parity: existing `apps/memory-mcp/tests/` (93 tests) ported to `bun test`; Python-created `memory.db` opened losslessly by Bun and read back with Python.
- Desktop tests green (`cargo test`, `swift test`) including new route-preference tests for `memory`.
- `apps/memory-mcp` unchanged and still passing (fallback).
- Memory eval (`evals/memory_eval.py`) continues to run against the Python fallback; against the Bun server as an optional smoke (the Bun server protocol-parity makes this a no-brainer, but keep LLM-eval time out of the default gate).
- Benchmarks recorded in the migration doc alongside Phase 1: bundle size, startup, idle RSS (memory is a tiny Bun server — target: same shape as Phase 1).

## Risks / decisions needing attention

1. **Scope of the store port** — `store.py` is 904 lines of interleaved SQL/window math; the port is the phase's real work. Mitigate by porting schema + invariants first (step 2), not tools.
2. **`bun:sqlite` limits** — `bun:sqlite` is synchronous and single-connection; port every `\.db` access through one serialized handle (same shape as Python's `locked` decorator). No promise pools.
3. **MiniLM + float32 BLOB parity** — vectors must load and match Python byte layout exactly or recall degrades silently. Fixture BLOB round-trip test in step 3.
4. **Deterministic redaction parity vs scope** — the Python suite's ~250 lines of deterministic regexes/validators is a full day of careful regex porting. If the parity suite fights, fall back to delegation only (deterministic silently degrades) and flag; do not port the ML pipeline in this phase. State in the migration doc which layer the Bun server ships.
5. **`--startup-context` parity** — the desktop feeds this into the first prompt; get the budget/empty-budget behavior bit-for-bit, or Claude Code's prompt drifts mid-migration.
6. **`--startup-context` is not gated by the router and stays direct** — same as today; do not drag memory through `vulcanus-gateway`.

## Explicitly NOT in Phase 2

The `Tool`/`CLI` contract in `vulcanus-kit` (lands with charts in Phase 3), warm sessions across turns (Phase 4), bundled `bun` runtime + modular installer (Phase 4), charts (Phase 3), new capabilities (Phase 5), neural redaction pipeline port (stays Python/opt-in), prompt/resource none (memory is direct), and any desktop build/installer changes beyond launch preference.

## Definition of done

- [x] Step 1: kit v0.2 — direct-MCP lifecycle in kit (`direct-server.ts`, `direct-tool.ts`, `startup.ts`, `text.ts`, `meta.ts`) + unit tests green
- [x] Step 2: `apps/memory` skeleton + exact store port + Python↔Bun db round-trip test green
- [x] Step 3: MiniLM embedder via vulcanus-ort + recall fusion parity (fixture rows + float32 BLOB round-trip) green
- [x] Step 4: 7 tools + prompt + startup-context + project-scope parity green
- [x] Step 5: deterministic redaction ported + parity suite green
- [x] Step 6: desktop wiring (Tauri + Swift) — prefer vulcanus-memory, fallback memory-mcp; route-preference tests green
- [x] Step 7: benchmarks + migration doc Phase 2 + CLAUDE.md sync; commit
