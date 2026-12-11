# Modular Capabilities Architecture & Migration Plan (Bun + Python)

Status: Phases 0–5 done in this checkout: Python diet, Bun gateway, Bun memory, Bun charts, the model tools on Desert Ant Labs' JavaScript SDK (`apps/models`, replacing the Python `apps/mcp`), warm host supervisor, bundled pinned bun, release CI + Homebrew tap, and the `algo` / `math` / `ml` capabilities. The Python charts/memory fallbacks are retired. Not done: the desktop's one-click capability installer (Phase 4).

> **Update (2026-12-10):** the Phase 5 CLIs (`apps/algo`, `apps/math`, `apps/ml` and their skills) were removed as
> unfinished, and `apps/media-mcp` (Python, Eraser on MLX/ONNX) was ported to the Bun CLI `apps/image-processing`
> (Eraser on ONNX Runtime, with the `image-processing` skill). The Python fallbacks `apps/charts-mcp` and
> `apps/memory-mcp` were retired once the Bun ports covered everything they did: charts gained OLS/LOWESS trendlines,
> the KDE distplot curve, pie `pull`, notched boxes with means, and 3D scatter/bubble charts (a raw Vega spec), with the
> statistics pinned to numpy/statsmodels/scipy values; memory keeps a `memory.db` the Python port wrote
> (`apps/memory/test/fixtures/python/`) and must open it and print the same startup context, and its agent eval moved
> to `apps/memory/evals/memory-eval.ts`. The Python fallback gateway (`mcp-gateway`, and `run_server`'s `--config`
> fronting of other servers) was removed too: release builds bundle `bun` and `vulcanus-gateway`, and every built-in
> capability needs `bun` anyway. What remains of Python is the toolkit for writing Python tools and servers, which
> `vulcanus-gateway` fronts through their `mcp-toolkit://catalog`. The sections below describe the plan as it was
> written.

Goal: keep Vulcanus fast, small on disk, low-RAM, and truly modular as new capabilities (charts, algorithms, math, optimization, classical machine learning, and beyond) are added—using **TypeScript on Bun** for MCP infrastructure, charts, and stateless CLIs, while keeping **Python (`uv`)** as opt-in capabilities for local ONNX/LiteRT/MLX models (`apps/mcp`, `apps/media-mcp`) and scientific/tabular ML (`math`, `ml`).

---

## 1. Why change: measured baseline

The desktop app bundles themselves stay small (`apps/vulcanus-macos/scripts/bundle-resources.sh` and `apps/vulcanus-ui/scripts/prepare.ts` bundle only manifests, skills, and pinned `uv`). The weight problem lives in the Python capability environments and the per-turn MCP lifecycle.

### Measured disk footprint (current checkout, macOS arm64)

| Project | `.venv` size | Largest dependencies |
|---|---:|---|
| `apps/mcp` | **826 MB** | `mlx` (238 MB), `onnxruntime_ep_mlx` (171 MB), `llvmlite` (130 MB), `onnxruntime` (75 MB), `ai_edge_litert` (37 MB), `onnx` (29 MB) |
| `apps/charts-mcp` | **617 MB** | `llvmlite` (130 MB), `scipy` (81 MB), `onnxruntime` (75 MB), `pandas` (53 MB), `plotly` (44 MB), `statsmodels` (43 MB), `matplotlib` (28 MB) |
| `packages/mcp-toolkit` | **341 MB** | `llvmlite` (130 MB), `onnxruntime` (75 MB), `numpy` (24 MB), `numba` (17 MB), `PIL` (12 MB), `tokenizers` + HF hub (~21 MB) |
| `apps/memory-mcp` | **221 MB** | `onnxruntime` (75 MB), `ai_edge_litert` (37 MB), `numpy` (24 MB), `PIL` (12 MB) |
| `apps/media-mcp` | **~300 MB+** | `mlx` (macOS arm64) or `onnxruntime` (other platforms), plus `mcp-toolkit` overhead (`llvmlite`, `fastembed`) |
| **Total (baseline)** | **~2.0+ GB** | Plus ~1.8 GB HF weights in `apps/mcp/docs/README.md`, ~470 MB `intfloat/multilingual-e5-small` in gateway, and `all-MiniLM-L6-v2` in memory |

### Four root causes

1. **`mcp-toolkit` taxes every Python capability with ~250–340 MB of unused code:**
   - `packages/mcp-toolkit/pyproject.toml` depends on `bm25>=0.3.16`, which pulls `bm25s[cli,core]` → `numba` (17 MB) → `llvmlite` (**130 MB** of LLVM) solely for BM25 over a few dozen tool descriptions.
   - `fastembed>=0.9.1` is a required base dependency, pulling `onnxruntime` (75 MB), `numpy`, `PIL`, `tokenizers`, and `huggingface_hub` into every CLI and downstream server—even `apps/charts-mcp` and `apps/media-mcp --no-embeddings`, which do not use embeddings.
2. **Eager Python imports make CLIs slow:**
   - `apps/charts-mcp/src/charts_mcp/main.py` imports all 15 tool modules at startup, eagerly loading `pandas`, `plotly`, `matplotlib`, `scipy`, and `statsmodels`.
   - Measured: `uv run --no-sync --project apps/charts-mcp charts list` takes **~2.05 s** just to list subcommands (~6 s across `list` → `--help` → run).
3. **Eager, sequential MCP startup multiplies per chat turn:**
   - `packages/mcp-toolkit/src/mcp_toolkit/main.py` connects to every enabled downstream MCP server eagerly and sequentially (`[d for d in ... if await d.connect(stack, ...)]`) at startup just to read their catalogs.
   - Claude Code and OpenCode spawn per user message (`apps/vulcanus-ui/src-tauri/src/harness.rs` and `apps/vulcanus-macos`), cold-starting `memory-mcp`, `mcp-gateway` (up to ~0.8 GB RAM for `multilingual-e5-small` per `search.py`), and every enabled downstream MCP server on every turn.
4. **No idle eviction for loaded models:**
   - In `apps/mcp/src/vulcanus/mcp/tools/audio/shared.py` (`@cache`) and `packages/mcp-toolkit/src/mcp_toolkit/local.py` (`Tool._ready`), loaded models remain resident for the lifetime of the server process.

---

## 2. Architecture & language decisions

### Decision summary

- **TypeScript + Bun** for core MCP infrastructure, charts, and stateless utility CLIs (`vulcanus-gateway`, `vulcanus-memory`, `vulcanus-charts`, `vulcanus-algo`, plus shared `packages/vulcanus-kit`).
- **Python (`uv`, opt-in)** for local neural model servers (`apps/mcp`, `apps/media-mcp`) and future heavy scientific/tabular ML CLIs (`apps/math`, `apps/ml`).
- **CLIs + Skills by default** for stateless/batch capabilities (`charts`, `algo`, `math`, tabular `ml`); **MCP only** for stateful or warm-model processes (`gateway`, `memory`, `apps/mcp`, `apps/media-mcp`).
- **Shared Bun runtime (not N separate ~80 MB compiled binaries):** bundle **one** checksum-pinned `bun` executable in desktop builds (or depend on `bun` once in Homebrew formulas) so each Bun capability ships as a tiny bundled `.js` artifact (~50 KB–2 MB) instead of duplicating the runtime across every tool.

### Why Bun (TypeScript) + Python (instead of Rust, Go, or compiling Python)

1. **Why not compile Python (PyInstaller / Nuitka / PyOxidizer)?**
   - Over 95% of `.venv` size is native C/C++/Fortran libraries (`mlx`, `onnxruntime`, `llvmlite`, `scipy`, `pandas`), not `.py` source files (<1 MB). Freezing Python bundles CPython + those shared libraries into each binary, breaking `uv`'s cache deduplication and increasing total disk footprint.
2. **Why TypeScript + Bun over Rust for MCP infrastructure, charts, and general CLIs?**
   - **Zero new language/toolchain:** `apps/vulcanus-ui` already uses TypeScript + Bun. Adding Rust crates for every capability meant slower compile cycles, borrow-checker/async-lifetime friction on JSON/SQLite/RPC glue, and a younger Rust MCP SDK.
   - **Reference MCP ecosystem & schema ergonomics:** `@modelcontextprotocol/sdk` is the reference MCP implementation (receiving protocol updates like `2026-07-28` first), and Zod gives Pydantic-level validation + JSON Schema generation with minimal boilerplate.
   - **Fast & low-RAM:** Measured on macOS arm64 (Bun `1.4.5`), a compiled/bytecode Bun CLI runs at **~17.5 MB RSS** and ~10–25 ms warm startup—far leaner than Node or Python scientific stacks. Bun's `--smol` mode tightens GC for idle MCPs, and Bun's experimental `--aot --trim` compiler (canary) will shrink standalone builds and RAM further once stable.
   - **Built-in SQLite + FTS5 (`bun:sqlite`) and native regexes:** `bun:sqlite` ships SQLite + FTS5 with zero CGo or native-addon compilation, and JavaScript's regex engine natively supports lookarounds (`(?<!...)`) and Unicode property escapes (`\p{L}`) (used by the deterministic redaction port, since removed; see Phase 2).
   - **Native JavaScript charting without embedding V8 in Rust:** Vega-Lite, Apache ECharts, and Plotly.js are already JavaScript. Running Vega-Lite (or ECharts) SSR directly in Bun and rasterizing SVG → PNG with `@resvg/resvg-js` produces **100% matching offline HTML and headless PNG** with zero browser dependency, sub-second builds, and ~25 ms startup.
3. **Why keep Python (`uv`) for local AI/media models & scientific/tabular ML?**
   - `apps/mcp` and `apps/media-mcp` rely on **ONNX Runtime + LiteRT (`.tflite`) + Apple Silicon MLX (`mlx`, `onnx2mlx`, `onnxruntime-ep-mlx`, `network_mlx.py`)**. Python is the only ecosystem where all three runtimes work cohesively across macOS/Linux/Windows.
   - Scientific optimization and tabular ML (`scipy`, `statsmodels`, `polars`, `scikit-learn`, `lightgbm`, `xgboost`, `cvxpy`) are far stronger in Python than JS/TS. Keeping them as opt-in `uv` CLIs with lazy imports keeps startup under ~150 ms while `uv`'s global hardlink cache deduplicates shared wheels (`numpy`, `scipy`) across environments.

---

## 3. Target modular layout & distribution

### Repository layout

Existing checkout discovery scans `apps/*` for `vulcanus-capability.json` / `vulcanus-mcp.json` (`docs/adding-a-cli.md`), so new Bun capabilities live under `apps/` alongside the existing Python capabilities, backed by shared TypeScript packages under `packages/`:

```text
package.json                    # Optional Bun workspace root for packages/ + Bun apps/
packages/
  vulcanus-kit/                 # Shared TS Tool<Args, Output> + Zod CLI/MCP stdio framework
  vulcanus-ort/                 # Optional dynamic ONNX Runtime + HF model cache helper
  mcp-toolkit/                  # Slimmed Python toolkit (pure-Python BM25, optional extras)
apps/
  gateway/                      # Bun/TS MCP server: vulcanus-gateway (proxy + catalog cache + search)
  memory/                       # Bun/TS MCP server: vulcanus-memory (bun:sqlite FTS5 + vectors)
  charts/                       # Bun/TS CLI: vulcanus-charts (Vega-Lite HTML + resvg PNG)
  algo/                         # Bun/TS CLI: vulcanus-algo (graphs, spatial, matching, scheduling)
  mcp/                          # Python (uv, opt-in): 15 ONNX/LiteRT/MLX audio/image/video/text models
  media-mcp/                    # Python (uv, opt-in): MLX/ONNX media models (e.g., background removal)
  math/                         # Python (uv, opt-in, lazy CLI): scipy, statsmodels, FFT, LP/MIP/convex
  ml/                           # Python (uv, opt-in, lazy CLI): polars, scikit-learn, LightGBM/XGBoost
  vulcanus-macos/               # Native SwiftUI client (bundles pinned bun + gateway + memory)
  vulcanus-ui/                  # Tauri + React client (bundles pinned bun + gateway + memory)
skills/
  chart-selection/
  algorithms/                   # Paired with apps/algo
  math-optimization/            # Paired with apps/math
  tabular-ml/                   # Paired with apps/ml
```

### Target footprint & distribution model

| Artifact | Stack | Kind | Bundled with Desktop? | Artifact Size | Startup | Runtime Requirement |
|---|---|---|---|---:|---:|---|
| Shared `bun` runtime | Native | Runtime | **Yes** (checksum-pinned) | ~80 MB *(paid once)* | — | Self-contained (or `brew install oven-sh/bun/bun`) |
| `vulcanus-gateway` | Bun / TS | MCP server | **Yes** | ~0.3–1 MB bundle | ~15–25 ms | Shared `bun`; optional `onnxruntime-node` for embeddings |
| `vulcanus-memory` | Bun / TS | MCP server (direct) | **Yes** | ~0.3–1 MB bundle | ~15–25 ms | Shared `bun` (`bun:sqlite` built in); optional ORT |
| `vulcanus-charts` | Bun / TS | CLI | Opt-in / modular download | ~4–10 MB (bundle + resvg) | ~25–50 ms | Shared `bun` (zero browser dependency) |
| `vulcanus-algo` | Bun / TS | CLI | Opt-in / modular download | ~0.2–1 MB bundle | ~15–20 ms | Shared `bun` |
| `apps/mcp` | Python (`uv`) | MCP server | Opt-in (`uv`) | ~650 MB venv + HF weights | lazy | `uv` + Python 3.13 |
| `apps/media-mcp` | Python (`uv`) | MCP server | Opt-in (`uv`) | ~180–250 MB venv + weights | lazy | `uv` + Python 3.13 |
| `apps/math`, `apps/ml` | Python (`uv`) | CLI | Opt-in (`uv`) | Shared `uv` cache | <150 ms (`list`) | `uv` + Python 3.13 |

### Distribution channels (Desktop + Homebrew + Standalone)

1. **Vulcanus Desktop (macOS & Linux/Windows):**
   - Bundles **one** checksum-pinned `bun` binary (matching the existing `prepare-uv.sh` / `prepare.ts` SHA-256 verification flow) plus the tiny `gateway` and `memory` JS bundles out of the box.
   - Optional Bun capabilities (`vulcanus-charts`, `vulcanus-algo`, etc.) download as small versioned archives (`.js` bundle + manifest + `catalog.json` + companion `SKILL.md` + SHA-256 manifest) from GitHub Releases into `<data_dir>/capabilities/` with zero runtime duplication.
2. **Homebrew tap (for standalone Claude Code / Codex / OpenCode users):**
   - **Recommended thin formulas (`brew install <tap>/vulcanus-gateway`, `vulcanus-memory`, `vulcanus-charts`, `vulcanus-algo`):** Each formula installs its small `.js` bundle and a thin launcher script in `bin/`, declaring `depends_on "oven-sh/bun/bun"` (or `depends_on "bun"`). Users install Bun **once** and every Vulcanus tool adds only ~1–10 MB.
   - **Optional single multi-command compiled binary (`brew install <tap>/vulcanus`):** Built with `bun build --compile --bytecode` exposing subcommands (`vulcanus gateway`, `vulcanus memory`, `vulcanus charts`) plus symlinks, paying the ~80 MB runtime once with zero external dependencies. Can adopt `--aot --trim` once it graduates from Bun canary to stable.
   - **`bunx` / global install:** Each package can also be run via `bunx` or `bun install -g` without extra packaging work.

---

## 4. Component designs

### 4.1 `packages/vulcanus-kit` (TypeScript equivalent of `mcp-toolkit`)

Replaces the Python toolkit for all Bun/TS capabilities. Minimal dependencies (`zod`, `@modelcontextprotocol/sdk` kept out of CLI-only entrypoints via separate exports).

- Uniform `Tool` contract:
  ```ts
  export interface Tool<TArgs extends z.ZodType, TOut extends z.ZodType> {
    name: string;
    description: string;
    args: TArgs;
    output: TOut;
    run(args: z.infer<TArgs>, ctx: ToolContext): Promise<z.infer<TOut>> | z.infer<TOut>;
  }
  ```
- Standard CLI contract (matching `docs/adding-a-cli.md`):
  - `<bin> list` — lists operations and descriptions (instant, zero heavy init).
  - `<bin> <op> --help` — auto-generated flags and defaults from the Zod schema.
  - `<bin> <op> --json '{...}'` — structured input for nested arguments, with individual flags overriding JSON fields.
  - `<bin> catalog` — emits JSON `catalog.json` (MCP `Tool` definitions) at build or install time for static gateway indexing.
  - Machine-readable JSON on `stdout`, diagnostics/progress on `stderr`, exit codes `0` (ok), `1` (runtime error), `2` (invalid args).

### 4.2 `packages/vulcanus-ort` (Optional ONNX Runtime embeddings)

- Lazily loads ONNX Runtime (`onnxruntime-node` or dynamic `libonnxruntime` from `<vulcanus_data_dir>/runtime/` or `VULCANUS_ORT_DYLIB`) only when semantic embeddings are requested.
- If ONNX Runtime is not installed or `--no-embeddings` is passed, `vulcanus-gateway` and `vulcanus-memory` degrade gracefully to BM25 / SQLite FTS5 rather than failing.
- Downloads and caches ONNX embedding models in the standard Hugging Face cache directory with revision pinning.

### 4.3 `apps/gateway` (`vulcanus-gateway` — Bun MCP gateway with lazy downstream startup)

Replaces `packages/mcp-toolkit`'s `mcp-gateway` command.

Key behavioral upgrades over the current Python gateway:
1. **Static/cached tool catalogs (no eager downstream booting):**
   - Each MCP manifest (`vulcanus-mcp.json`) can point to a static `catalog.json` (generated at build time for first-party servers) or cache the discovered catalog on first connect in `<data_dir>/cache/catalogs/<id>.json`.
   - Dynamic cache keys incorporate the full server configuration (`command`, `args`, relevant `env`, or `url`) in addition to the target executable/bundle's mtime/hash so configuration or binary changes automatically invalidate stale entries.
   - Cached catalogs remain valid across turns (preserving lazy startup with **<25 ms** indexing and zero downstream spawns) and refresh on configuration/artifact change, TTL expiry for remote/third-party servers, an explicit **Refresh** in Capabilities settings, or a `tools/list_changed` notification once a server is running.
2. **Lazy downstream spawn on first `call_tool`:**
   - Downstream MCP servers (such as `apps/mcp` and `apps/media-mcp`) are only spawned when the agent actually invokes `call_tool` targeting that namespace.
   - If a server lacks a cached catalog (e.g., a third-party MCP in `servers.json`), `vulcanus-gateway` connects to uncached servers **in parallel** (`Promise.allSettled`) instead of sequentially, then caches their catalogs.
3. **Lightweight search:**
   - Pure-TypeScript BM25 (zero LLVM/numba!) fused via RRF with optional embeddings (`intfloat/multilingual-e5-small` via `packages/vulcanus-ort`, loaded lazily in the background only after `tools/list` / `search_tools`).
   - Preserves exact MCP `2026-07-28` proxy semantics (`search_tools`, `call_tool`, `mcp-toolkit://catalog` compatibility, `--mode proxy|dynamic|both`, `--no-embeddings`).

### 4.4 `apps/memory` (`vulcanus-memory` — Bun port of `apps/memory-mcp`)

Ports `apps/memory-mcp` directly while preserving 100% SQLite database compatibility (existing user `memory.db` files work unchanged without migration).

- **Storage:** Built-in `bun:sqlite` with FTS5 (`memories`, `entities`, `entity_aliases`, `memory_entities`, `memory_sources`, `meta` schema identical to `apps/memory-mcp/src/memory_mcp/store.py`).
- **Recall:** FTS5 keyword search + `Float32Array` dot-product cosine similarity over stored float32 embedding BLOBs + RRF fusion + entity-graph traversal + exponential decay.
- **Embeddings:** `all-MiniLM-L6-v2` via `packages/vulcanus-ort` (loaded lazily in background; FTS5-only fallback when unavailable).
- **Redaction decoupling (important design update):**
  - The original plan kept `packages/vulcanus-redact` (a Python port of Redact on LiteRT) and ported its deterministic regexes to TypeScript. Both ran Desert Ant Labs' model outside their SDK, so both are removed: `memory_recall(redact=True)` calls `vulcanus-models redact-texts`, which runs Redact through `@desert-ant-labs/redact`, and fails closed where that is unavailable.
- **Direct MCP interface:** Keeps all 7 tools (`memory_remember`, `memory_recall`, `memory_update`, `memory_forget`, `memory_consolidate`, `memory_explore`, `memory_entity`), `memory_protocol` prompt, and `--startup-context` CLI mode unchanged.

### 4.5 `apps/charts` (`vulcanus-charts` — Bun + Vega-Lite + `@resvg/resvg-js`)

Replaces `apps/charts-mcp` (617 MB Python venv, 2.05 s startup, dual Plotly/Matplotlib renderers that drift).

- **Rendering engine:** `vega-lite` + `vega` running natively in Bun:
  - **HTML output:** Compiles Vega-Lite → Vega and writes a single self-contained offline HTML file with the Vega/Vega-Lite JS bundle inlined (zero external CDN scripts), ready for Vulcanus's network-blocked board webview.
  - **PNG / SVG output:** Renders Vega → SVG in-process (`view.toSVG()`) and rasterizes SVG → PNG via `@resvg/resvg-js` with bundled open-source sans/mono fonts → **pixel-identical** to the interactive HTML, rendered headlessly with no browser.
- **Data loading & transforms:** Lightweight TS CSV parsing + aggregation (`sum`, `mean`, `min`, `max`), OLS/LOWESS trendlines, binning, and KDE/contour precomputation (`d3-contour`, `simple-statistics`).
- **Custom chart escape hatch:** Replaces `charts run script.py` with:
  ```sh
  vulcanus-charts render --spec chart.vl.json --out output/custom [--png] [--theme dark]
  ```
  Accepts any full Vega-Lite or Vega JSON specification (facets, multi-panel, dual y-axes, layered annotations). Before rendering, `vulcanus-charts` inspects spec resource references: local data files inside the working folder (`data.url`) are inlined as embedded data values, while remote/external URLs (`http://`, `https://`, external image/font/plugin URLs) are rejected with a clear error so rendered HTML never depends on external resources.
- **Chart catalog parity (all 15 families from `skills/chart-selection/SKILL.md`):**
  - Native Vega-Lite specs: `scatter` (2D), `bubble` (2D), `line` (straight/spline/step/area/stacked), `bar` (grouped/stacked/relative/horizontal), `pie`/`donut`, `error_bar`, `box`, `histogram`, `distplot` (histogram + KDE/normal + rug), `2d_histogram`, `heatmap`, `imshow`, `log`, `contour` (via `d3-contour` rendered as Vega-Lite/Vega geoshape layers), `ternary` (barycentric coordinate transform to 2D simplex axes).
  - **3D scatter/bubble (`scatter_3d`, `bubble_3d`):** Decide during Phase 3 whether to (a) drop 3D scatter/bubble (note `skills/chart-selection/SKILL.md` already cautions against 3D overlap) or (b) render interactive 3D HTML with an embedded offline ECharts-GL / Plotly.js template while projecting 2D/isometric PNGs.

### 4.6 New modular capabilities (`algo` in Bun; `math` & `ml` in lean Python)

All three follow the **CLI + Skill** architecture (zero idle RAM, zero startup overhead when unused):

1. **`apps/algo` (`vulcanus-algo`, Bun/TS CLI + `skills/algorithms/SKILL.md`):**
   - Graphs (shortest path, MST, max flow, topological sort, SCC, community detection), spatial indexing/geometry (convex hulls, nearest neighbors, polygon ops via `rbush`/Turf), fuzzy/exact string matching, combinatorial & scheduling helpers, fast JSON/JSONL/CSV transforms.
2. **`apps/math` (`vulcanus-math`, opt-in Python `uv` CLI + `skills/math-optimization/SKILL.md`):**
   - Lazy-imported `scipy`, `statsmodels`, `numpy`, and `highspy`/`cvxpy` (linear algebra, hypothesis tests, FFT/filtering, LP/MIP/convex optimization). Keeping this in Python avoids re-inventing scientific solvers while lazy imports keep `list`/`--help` fast (<150 ms).
3. **`apps/ml` (`vulcanus-ml`, opt-in Python `uv` CLI + `skills/tabular-ml/SKILL.md`):**
   - Lazy-imported `polars`, `scikit-learn`, `lightgbm`/`xgboost`: fast CSV/Parquet profiling & ETL, cross-validation & metrics (ROC-AUC, F1, RMSE, feature importance), ONNX export, plus optional Vega-Lite spec emission for `vulcanus-charts`.

### 4.7 The model tools: from Python ports to Desert Ant Labs' JavaScript SDK (done)

> **Superseded.** The plan below kept `apps/mcp` in Python. Desert Ant Labs publish an official JavaScript SDK (`@desert-ant-labs/*`, native builds for darwin-arm64, linux-x64 and linux-arm64), and asked for it to be used rather than ports of their models. `apps/models` (`vulcanus-models`, server id `vulcanus`, so tool names stay `vulcanus__*`) now serves 17 of the 18 tools over it and `apps/mcp` is deleted:
>
> - One worker process per model (`src/pool.ts`, `src/worker.ts`): the native libraries cannot share a process; cancelling a call kills its worker; idle workers stop after `VULCANUS_IDLE_UNLOAD_SECONDS`.
> - `create_video_clips` is dropped (no JavaScript Clips package); `enhance_speech` loses `style`, `detect_toxic_content` its engine choice, `classify_topics` `english_only`. No MLX path: the SDK's native core accelerates itself.
> - Platforms without native builds (Windows, Intel Macs) show the capability as unavailable (manifest `platforms`). Non-WAV audio needs `ffmpeg`.
> - Licensing: the SDK sends anonymous license events; `DESERT_ANT_API_KEY` attributes them. The desktops set it from Capabilities settings (manifest `settings` → `capabilityEnv` in `settings.json`, owner-only → the launch env, the router config's per-server `env` and direct harness configs).
> - `packages/vulcanus-redact` (a Python port of `Redact` that ran the model outside the SDK) is removed, along with the TypeScript port of its deterministic layer. Both memory servers now redact through the SDK by calling `vulcanus-models redact-texts`, failing closed where it is unavailable; memory manifests carry `"settingsFrom": ["vulcanus"]` so the desktops pass `DESERT_ANT_API_KEY`. `apps/media-mcp` (Eraser, a first-party model) stays Python.
>
> The original plan is kept for its Phase 0 notes:

`apps/mcp` (15 audio/video/image/text models) and `apps/media-mcp` (Eraser background removal) stay in Python (`uv`) because they combine ONNX Runtime, LiteRT, and Apple Silicon MLX (`onnx2mlx`, `onnxruntime-ep-mlx`, `network_mlx.py`), and their dominant cost is Hugging Face weights rather than Python itself.

Targeted cleanup for `apps/mcp`, `apps/media-mcp`, and `packages/mcp-toolkit`:
1. **Remove `bm25>=0.3.16`** from `packages/mcp-toolkit/pyproject.toml` (immediately removes `numba` + `llvmlite` = **-147 MB** from every Python project). Replace with ~30 lines of pure-Python BM25.
2. **Split `packages/mcp-toolkit` into extras:**
   - base: `pydantic` only (for `Tool` and `run_cli`)
   - `[mcp]`: `mcp`, `httpx2`
   - `[gateway]`: `fastembed`, `numpy` (only needed when running Python `mcp-gateway` standalone)
3. **Add `catalog.json` export** to `apps/mcp` and `apps/media-mcp` (e.g., `vulcanus catalog > catalog.json`) so `vulcanus-gateway` indexes all model tools statically without spawning Python until a tool is actually called.
4. **Add idle model eviction** (configurable TTL, e.g. `VULCANUS_IDLE_UNLOAD_SECONDS=600`) to `Tool` / `apps/mcp/src/vulcanus/mcp/tools/audio/shared.py` so long-lived sessions release loaded models from RAM after inactivity.

### 4.8 Desktop host supervisor & lifecycle upgrades

Applies to both `apps/vulcanus-ui/src-tauri/src/host.rs` (Linux/Windows) and `apps/vulcanus-macos/VulcanusKit/Sources/VulcanusCore/Host/HostSupervisor.swift` (macOS):

1. **Keep warm MCP servers alive across turns (connection multiplexing / pooling):**
   - Currently, every Claude Code / OpenCode message spawns a new harness → spawns new `vulcanus-gateway` + `vulcanus-memory` + downstream MCPs → kills them when the turn finishes.
   - Instead, `HostSupervisor` keeps a single warm instance of `vulcanus-gateway` and `vulcanus-memory` per logical workspace/capability config (with an idle shutdown timer, e.g., 10–15 min after the last turn).
   - Bridge connections from each turn attach to the warm MCP process (or a lightweight stdio multiplexer inside `vulcanus-gateway` / `vulcanus-memory`), turning per-turn MCP startup from seconds into **~1 ms** and keeping loaded models warm across follow-up messages.
2. **Bundled checksum-pinned `bun` runtime + modular capability installer:**
   - Bundle a pinned `bun` binary alongside pinned `uv` in desktop builds (SHA-256 verified on prepare, matching `prepare-uv.sh` / `prepare.ts`).
   - Extend `vulcanus-capability.json` with an optional `install` metadata block (GitHub Release asset URL template + SHA-256 manifest + optional `requiresRuntime: ["bun"] | ["uv"] | ["onnxruntime"]`).
   - Capabilities in **Capabilities and skills** show three states: **Installed (enabled/disabled)**, **Available to install** (1-click download & checksum verification into `<data_dir>/capabilities/`), or **Unavailable** (missing prerequisite).
   - Existing checkout-based dev discovery (`apps/*`) continues to work seamlessly alongside installed bundles and Homebrew commands on `PATH`.

---

## 5. Phased migration plan

Each phase is shippable and independently verifiable; nothing breaks mid-migration.

### Phase 0 — Immediate Python diet & quick wins (1–2 days)
- **Status: done** (this checkout).
- **Scope:**
  - Replace `bm25>=0.3.16` in `packages/mcp-toolkit/pyproject.toml` and `packages/mcp-toolkit/src/mcp_toolkit/search.py` with pure-Python BM25.
  - Move `fastembed` and `mcp` into optional extras in `packages/mcp-toolkit/pyproject.toml`; update `apps/mcp/pyproject.toml`, `apps/media-mcp/pyproject.toml`, and `apps/charts-mcp/pyproject.toml` accordingly.
  - Defer heavy imports (`pandas`, `plotly`, `matplotlib`, `scipy`, `statsmodels`) in `apps/charts-mcp` so `charts list` / `--help` become fast immediately while the Bun replacement is built.
  - Parallelize downstream connections (`asyncio.gather`) in `packages/mcp-toolkit/src/mcp_toolkit/main.py` and add idle model unloading in `apps/mcp`.
- **Verification:**
  - `pytest` passes across `packages/mcp-toolkit` (33), `apps/mcp` (252; 9 pre-existing failures — a `faces_detect` example, a `docs/models/eye.md` example, 3 moderator references, 2 swimwear fixtures and 2 image-tool fixtures, all reproduced on the clean checkout), `apps/media-mcp` (47), `apps/memory-mcp` (93), `apps/charts-mcp` (53).
  - Measured `.venv` sizes: `packages/mcp-toolkit` 341 MB → 18 MB (base) / 182 MB (dev); `apps/mcp` 826 MB → 236 MB (dev, no `mlx` extra); `apps/charts-mcp` 617 MB → 374 MB; `apps/media-mcp` 435 MB (unchanged runtime weight; only the `mcp-toolkit` overhead dropped); `apps/memory-mcp` 229 MB.
  - `charts list` startup: ~2.05 s → ~0.23 s (`charts --help` ~0.23 s; `charts <tool> --help` imports the real tool, ~0.55 s).
- **Notes:**
  - The pure-Python BM25 (`packages/mcp-toolkit/src/mcp_toolkit/search.py`) is dependency-free; `fastembed` and `numpy` are imported lazily only when embeddings are enabled. A server passed `--no-embeddings` (or offline) degrades to BM25-only with no hard dependency.
  - `packages/mcp-toolkit` now ships `Tool`, `run_cli` and `report_progress` with `pydantic` alone; `run_server` and everything behind it need the `[mcp]` extra, and the standalone `mcp-gateway` needs `[mcp,gateway]`. The dev extra in `mcp-toolkit`'s own `pyproject.toml` installs everything so its tests exercise the full path.
  - `apps/charts-mcp` builds its tools lazily (`charts_mcp/lazy.py`) so `charts list` / `charts --help` read names and descriptions from source without importing pandas/plotly/scipy/statsmodels; the real tool module is imported on the first access to its args schema or on the first call.
  - Idle model eviction: `Tool` drops its loaded models after `VULCANUS_IDLE_UNLOAD_SECONDS` of inactivity (default 600, `0` disables); the `apps/mcp` tools clear their shared module-level caches (`voz`, `eye`, `gist`, toxic models) and set their model attributes to `None` in `teardown()`.

### Phase 1 — Bun workspace foundation + `vulcanus-gateway`
- **Status: done** (this checkout).
- **Scope:**
  - Create `packages/vulcanus-kit`, `packages/vulcanus-ort`, and `apps/gateway`.
  - Implement static/cached `catalog.json` loading, lazy downstream server spawn on first `call_tool`, parallel fallback for uncached third-party MCPs, pure-TS BM25 + optional lazy ONNX embeddings, and MCP `2026-07-28` proxy protocol.
  - Add `catalog` subcommand to `apps/mcp` and `apps/media-mcp`, and generate static `catalog.json` files.
  - Wire desktop discovery (`apps/vulcanus-ui/src-tauri/src/harness/mcp.rs` and `apps/vulcanus-macos/.../Capabilities.swift`) to prefer `vulcanus-gateway` when present (fallback to `uv run mcp-gateway` during transition).
- **Verification — all green:**
  - Bun suites: `packages/vulcanus-kit` (34), `packages/vulcanus-ort` (8), `apps/gateway` (16 incl. lazy-spawn invariant, nested-gateway parity, catalog resource, subscriptions, static-catalog boot, desktop-wired catalog config handoff).
  - Python suites: `mcp-toolkit` (33), `apps/mcp` (252 + 9 pre-existing), `apps/media-mcp` (47).
  - Desktop suites: `cargo test` (Rust, incl. catalog resolution / config writing / bun-gateway runtime paths) and `swift test` (macOS, incl. the same + fingerprint insensitivity to catalog changes).
  - Measured (macOS arm64, Bun 1.4.5): `bun build` bundle **0.79 MB** (218 KB gzipped; zero-dependency — `vulcanus-ort` external); cold startup **~30 ms** (bun spawn floor ~12 ms + ~18 ms gateway logic; target <25 ms — not met, bundle kept honest, the Python gateway is unchanged); idle RSS **~47.6 MB** with `--no-embeddings` (target <30 MB — not met).
  - Lazy-spawn invariant automated: static catalog → zero downstream spawns after `tools/list`; one spawn per target server on first `call_tool`.

### Phase 2 — `vulcanus-memory` + bundled `bun` runtime — DONE (memory port; bundled `bun` runtime deferred to Phase 4)
- **Scope:**
  - Implemented `apps/memory` (`vulcanus-memory`): `bun:sqlite` + FTS5 + `Float32Array` vector recall + entity graph + all 7 direct MCP tools + `memory_protocol` prompt + `--startup-context` + `--project` scope selection. Shares the Python `memory.db` layout exactly (same schema, meta keys, float32 BLOB vector uploads, key tables).
  - Ported the deterministic PII redaction layer to TypeScript (`src/redact/`) with parity against the Python detector; neural redaction stayed Python-only (`packages/vulcanus-redact`) behind `VULCANUS_REDACT_CMD`. **Superseded:** both ports ran Redact outside Desert Ant Labs' SDK and are removed; `memory_recall(redact=True)` now calls `vulcanus-models redact-texts` (the SDK) in both memory servers.
  - Desktop (Tauri + Swift) prefers `vulcanus-memory` on PATH (host mode), then a dev checkout via `bun`, then the Python `memory-mcp` (checkout via `uv`, or on PATH). Memory stays direct — never routed.
  - Bundling `bun` + the `memory` bundle is deferred to Phase 4 (modular installer). `apps/memory-mcp` stays as the fallback; `apps/memory` and `apps/memory-mcp` share the `memory` id, so both desktops pick the Bun port when available.
- **Verification (all green):**
  - Bun suite (`cd apps/memory && bun test`): 41 tests — store round-trip (Python-created db read losslessly), recall fusion parity (RRF, BM25 fallback, float32 BLOB round-trip), 7-tool contract, protocol byte parity (PROTOCOL/core-block/startup-context), project-scope parity (non-git / git / worktree), redaction parity, stdio handshake.
  - `apps/memory` CLI: byte-identical `--startup-context` output, ~6x faster startup (38 ms vs 256 ms).
  - Desktop: Tauri (`cargo test` 68 pass) + Swift (`swift test` 133 pass) — memory launch preference tests included.
  - Opening a Python-created `memory.db` with the Bun port: recall/update/consolidate verified losslessly (fixture from `test/fixtures/make_python_db.py`).

### Phase 3 — `vulcanus-charts` (Bun + Vega-Lite + `@resvg/resvg-js`)
- **Status: done** (this checkout).
- **Scope:**
  - Implement `apps/charts` producing bundled offline HTML and identical headless PNG (`--png`) via Vega-Lite + `@resvg/resvg-js`.
  - Implement all chart subcommands + `vulcanus-charts render --spec <file.vl.json>` (replacing `charts run script.py`), inlining local workspace `data.url` files and rejecting external/remote resource URLs with a clear error.
  - Update `skills/chart-selection/SKILL.md` to direct agents to the app's resolved CLI prefix (`<cli> list`), using `render --spec` when `vulcanus-charts` is active while keeping the `run script.py` fallback usable during transition.
  - Wire desktop discovery to prefer `vulcanus-charts` when installed or built in a checkout, keeping `apps/charts-mcp` as an explicit fallback until Phase 4's modular installer ships.
- **Verification (all green):**
  - `cd apps/charts && bun test`: 50 tests — all 15 tools render offline HTML + PNG (PNG verified byte-valid), CLI contract (`list`/`--help`/`catalog`/exit codes), `render --spec` inlines local CSV `data.url` and rejects remote URLs with a clear error, HTML self-containment scan (no external `src`/`href` references).
  - Parity suite (`tests/parity.test.ts`): subprocess comparison vs Python for scatter/bar/histogram — identical tool names and output contract, startup latency ~245 ms Python vs ~64 ms Bun, offline-HTML self-containment. Skipped gracefully when the Python port can't run on the machine.
  - Desktop wiring (Tauri + Swift): `vulcanus-charts` on PATH → dev checkout via `bun` → `uv run --project apps/charts-mcp charts` fallback, mirroring memory; routing-preference tests green (`cargo test charts`, `swift test --filter charts`).
  - Skill/docs sync (`skills/chart-selection/SKILL.md`, `apps/charts/README.md`, this doc) lands in the same commits.
- **Notes:**
  - 3D (`z`) is rejected with a clear fallback message; distplot keeps bins + normal curve (KDE/lowess dropped, Python fallback keeps them); trendline is OLS-only; ternary uses barycentric projection (approximately 2D).
  - `charts run script.py` is replaced by `render --spec <file.vl.json>` — local `data.url` inlined, remote URLs rejected with an error naming the URL. The Python fallback keeps `run`.
- **Verification (remaining, Phase 4):** end-to-end validation on Claude Code/Codex/OpenCode and retirement of `apps/charts-mcp` (waiting on Phase 4's modular installer).

### Phase 4 — Host supervisor warm sessions, modular installer & Homebrew tap
- **Status: done, except the one-click installer UI.**
  - **Warm processes** (Rust `host.rs` `Warm`, Swift `WarmProcess.swift`): the router and memory are registered `warm`; when a bridge disconnects the process is kept, and the next turn with the same launch (key: command, args with the router config compared by content, cwd, env) attaches to it. One connection at a time (a concurrent one gets a cold process); messages are framed by line; request ids are rewritten per connection so a late answer never reaches the next one (and restored in the `_meta` subscription stamp of `subscriptions/listen` notifications, MCP 2026-07-28, or modern clients never see the acknowledgement); requests left pending are cancelled with `notifications/cancelled`; an idle process stops after `VULCANUS_WARM_SECONDS` (default 600, `0` disables). The gateway, both memory servers and the model server all accept a repeated `initialize`.
  - **Bundled bun 1.4.5**, checksum-pinned twice (archive from the official `SHASUMS256.txt`, extracted executable): `apps/vulcanus-ui/scripts/prepare-bun.ts` (Linux targets) and `apps/vulcanus-macos/scripts/prepare-bun.sh` (universal binary), next to uv in `sandbox-runtime/`, with bun's license. `which_host`/`whichHost("bun")` fall back to it. Both apps also ship single-file builds of the gateway and memory in their `apps/` resource (no node_modules; `vulcanus-ort` stays external, so they degrade to keywords/FTS5), so a fresh install routes tools without bun, uv or Python.
  - **Release CI** (`.github/workflows/release.yml`, on `v*` tags): per platform (darwin-arm64, linux-x64, linux-arm64) `scripts/release/package.ts` builds every Bun app with a `vulcanus.release` block in its `package.json` (gateway, memory, charts, models, algo) into `vulcanus-<app>-<version>-<platform>.tar.gz` — bundle, externals installed with `bun install --production` and pruned to the platform (models: 964 → 71 MB), manifest, catalog, launcher — plus `release-<platform>.json` and `SHA256SUMS`. Windows and compiled single binaries are not built (see risks).
  - **Homebrew tap**: `scripts/release/formulas.ts` writes `vulcanus-<app>.rb` per capability (`depends_on "oven-sh/bun/bun"`, per-platform url/sha256, launcher, caveats, smoke test); the workflow pushes them to `HOMEBREW_TAP_REPO` when `HOMEBREW_TAP_TOKEN` is set.
  - **Not done:** download/verify/install/uninstall from the desktop's Capabilities UI. Packaged desktops find released capabilities on PATH (Homebrew) or their bundled gateway/memory.
- **Scope (as planned):**
  - Upgrade `HostSupervisor` (Rust + Swift) to keep warm MCP processes (`vulcanus-gateway`, `vulcanus-memory`) alive across turns with an idle timeout.
  - Add release CI workflow building versioned capability bundles (`vulcanus-{gateway,memory,charts,algo}`) + SHA-256 manifests and optional compiled multi-command binaries for `darwin-arm64`, `linux-x64`, `linux-arm64`, and `windows-x64`.
  - Publish Homebrew tap formulas (`depends_on "oven-sh/bun/bun"` for thin per-capability installs, plus optional standalone compiled `vulcanus` formula).
  - Add 1-click download/verify/install/uninstall in the desktop Capabilities UI.
- **Verification:**
  - Multi-turn Claude Code and OpenCode sessions reuse warm `vulcanus-gateway` and `vulcanus-memory` PIDs.
  - Fresh desktop install works out of the box with bundled `bun` + `gateway` + `memory`, and installs `vulcanus-charts` / `vulcanus-algo` on demand without `uv` or Python installed.
  - Standalone `brew install` works cleanly in Claude Code, Codex, and OpenCode outside the desktop app.

### Phase 5 — New modular capabilities (`vulcanus-algo`, `vulcanus-math`, `vulcanus-ml`)
- **Status: done.** `apps/algo` (Bun, 10 tools: shortest path, spanning tree, topological sort, components/SCC, max flow + min cut, convex hull, nearest neighbours, fuzzy matching, Hungarian assignment, critical-path scheduling; 14 tests; in releases), `apps/math` (Python, numpy + scipy/HiGHS: linear systems, matrix analysis, 11 hypothesis tests, OLS, spectra, LP/MIP with shadow prices; 8 tests), `apps/ml` (Python, polars + scikit-learn: profiling, SQL over files, training with cross-validation vs a baseline, predict, evaluate; optional `onnx` extra; 8 tests). Skills: `algorithms`, `math-statistics`, `tabular-ml`. Rbush/Turf, cvxpy, LightGBM/XGBoost were left out: brute-force k-NN, HiGHS and histogram gradient boosting cover the planned cases without them. `math`/`ml` are uv projects (no Homebrew formula).
- **Scope (as planned):**
  - Build and release each capability independently with its own `vulcanus-capability.json` and `skills/<name>/SKILL.md`:
    1. `apps/algo` (Bun/TS CLI: graphs, routing, spatial geometry, matching, scheduling)
    2. `apps/math` (opt-in Python `uv` CLI with lazy imports: linear algebra, statistics, FFT, LP/MIP/convex optimization)
    3. `apps/ml` (opt-in Python `uv` CLI with lazy imports: Polars ETL/profiling, scikit-learn, LightGBM/XGBoost training/evaluation, ONNX export, Vega-Lite spec emission)
- **Verification:**
  - Standalone CLI tests (`list`, `--help`, JSON stdout, stderr diagnostics, exit codes) + end-to-end desktop harness tests for each capability.

---

## 6. Risks, trade-offs, and open questions

- **Shared `bun` runtime vs. compiled executables:** Stable Bun (`1.4.x`) `--compile` embeds the full ~80 MB runtime per binary, so shipping N separate compiled binaries wastes disk space. Using one shared pinned `bun` (desktop) or `depends_on "oven-sh/bun/bun"` (Homebrew) keeps each capability tiny (~0.3–10 MB). Re-evaluate standalone compiled binaries once Bun's experimental `--aot --trim` graduates from canary to stable and handles native addons cleanly.
- **Native addons in Bun (`@resvg/resvg-js`, `onnxruntime-node`):** Both ship prebuilt N-API binaries per OS/architecture, so CI release archives must package the matching platform binary per target (and bundle a clean sans/mono font with `vulcanus-charts` so headless PNG labels render identically on minimal Linux installs).
- **`memory_recall(redact=True)` parity:** Settled — both memory servers call `vulcanus-models redact-texts`, so Redact runs only through Desert Ant Labs' SDK; no port of the model or its deterministic layer is kept.
- **3D charts (`scatter_3d`, `bubble_3d`):** Vega-Lite is 2D. Confirm before Phase 3 whether to drop 3D scatter/bubble or support them via an embedded offline ECharts-GL / Plotly.js HTML template.
- **macOS Gatekeeper / Linux packaging for bundled `bun`:** Verify pinned `bun` checksums on every build (same provenance model as `prepare-uv.sh` / `prepare.ts`) and ensure ad-hoc/hardened-runtime signing on macOS includes the bundled `bun` executable and any `.node` native addons.
