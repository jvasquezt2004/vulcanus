# Modular Native Capabilities Architecture & Migration Plan

Status: Proposed architecture and migration roadmap (not yet implemented).

Goal: keep Vulcanus fast, small on disk, low-RAM, and truly modular as new capabilities (algorithms, math, optimization, classical machine learning, and beyond) are added—while keeping `apps/mcp` (local ONNX/LiteRT/MLX media and NLP models) as the single opt-in Python capability.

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
| **Total (3 apps + gateway)** | **~2.0 GB** | Plus ~1.8 GB HF weights in `apps/mcp/docs/README.md`, ~470 MB `intfloat/multilingual-e5-small` in gateway, and `all-MiniLM-L6-v2` in memory |

### Four root causes

1. **`mcp-toolkit` taxes every Python capability with ~250–340 MB of unused code:**
   - `packages/mcp-toolkit/pyproject.toml` depends on `bm25>=0.3.16`, which pulls `bm25s[cli,core]` → `numba` (17 MB) → `llvmlite` (**130 MB** of LLVM) solely for BM25 over a few dozen tool descriptions.
   - `fastembed>=0.9.1` is a required base dependency, pulling `onnxruntime` (75 MB), `numpy`, `PIL`, `tokenizers`, and `huggingface_hub` into every CLI and downstream server—even `apps/charts-mcp`, which no longer uses embeddings at all.
2. **Eager Python imports make CLIs slow:**
   - `apps/charts-mcp/src/charts_mcp/main.py` imports all 16 tool modules at startup, eagerly loading `pandas`, `plotly`, `matplotlib`, `scipy`, and `statsmodels`.
   - Measured: `uv run --no-sync --project apps/charts-mcp charts list` takes **~2.05 s** just to list subcommands (~6 s across `list` → `--help` → run).
3. **Eager, sequential MCP startup multiplies per chat turn:**
   - `packages/mcp-toolkit/src/mcp_toolkit/main.py` connects to every enabled downstream MCP server eagerly and sequentially (`[d for d in ... if await d.connect(stack, ...)]`) at startup just to read their catalogs.
   - Claude Code and OpenCode spawn per user message (`apps/vulcanus-ui/src-tauri/src/harness.rs` and `apps/vulcanus-macos`), cold-starting `memory-mcp`, `mcp-gateway` (up to ~0.8 GB RAM for `multilingual-e5-small` per `search.py`), and every enabled downstream MCP server on every turn.
4. **No idle eviction for loaded models:**
   - In `apps/mcp/src/vulcanus/mcp/tools/audio/shared.py` (`@cache`) and `packages/mcp-toolkit/src/mcp_toolkit/local.py` (`Tool._ready`), loaded models remain resident for the lifetime of the server process.

---

## 2. Architecture & language decisions

### Decision summary

- **All modular native capabilities in a single Rust Cargo workspace (`crates/`), released as independent standalone binaries.**
- **`apps/mcp` remains the sole Python (`uv`) capability** (trimmed and opt-in) for its 15 local ONNX/LiteRT/MLX audio, image, video, and NLP model pipelines.
- **CLIs + Skills by default** for stateless/batch capabilities (`charts`, `algo`, `math`, tabular `ml`); **MCP only** for stateful or warm-model processes (`gateway`, `memory`, `apps/mcp`).

### Why Rust across the board (instead of compiling Python, Bun AOT, or adding Go)

1. **Why not compile Python (PyInstaller / Nuitka / PyOxidizer)?**
   - Over 95% of `.venv` size is native C/C++/Fortran libraries (`mlx`, `onnxruntime`, `llvmlite`, `scipy`, `pandas`), not `.py` source files (<1 MB). Freezing Python bundles CPython + those shared libraries into each binary, breaking `uv`'s cache deduplication and increasing total disk footprint.
2. **Why Rust for `charts` (instead of Bun AOT or Go)?**
   - Vulcanus charts require **self-contained offline interactive HTML** (the board webview blocks network requests) **and** **headless static PNG (`--png`)** with no browser dependency.
   - Switching from Plotly + Matplotlib (two separate renderers that drift, as noted in `skills/chart-selection/SKILL.md`) to **Vega-Lite via [`vl-convert-rs`](https://github.com/vega/vl-convert)** produces **100% matching offline HTML (`bundle: true`) and PNG/SVG/PDF from a single declarative JSON spec**, completely replacing `charts run script.py` with `charts render spec.json`.
   - Keeping `charts` in Rust avoids experimental Bun AOT (`bun compile --trim`) and avoids Go's split-renderer gap (`go-echarts` HTML vs `go-analyze/charts` partial PNG coverage).
3. **Why Rust over Go for plumbing/CLIs (`gateway`, `memory`, `algo`)?**
   - Both Rust and Go produce small, fast, standalone binaries. However, Vulcanus already maintains four languages (Swift, Rust in `apps/vulcanus-ui/src-tauri`, TypeScript/React, and Python).
   - Keeping all native capabilities in **Rust** avoids introducing a 5th language/toolchain/CI matrix, shares one `vulcanus-tool-kit` crate (uniform `Tool` trait, CLI arg parsing, JSON schemas, MCP stdio transport), and shares one dynamically loaded `libonnxruntime` (`ort` crate with `load-dynamic`) across `gateway`, `memory`, and `ml` without CGo cross-compilation friction.
   - For AI-agent legibility and maintainability, a strict, small `vulcanus-tool-kit` macro/trait mirrors `mcp_toolkit.Tool` so adding any new Rust tool is boilerplate-free (`Args` struct + `Result` struct + `run()`).

---

## 3. Target modular layout

### Repository layout

```text
crates/
  Cargo.toml                    # Rust workspace root (shared release profile & dep pins)
  vulcanus-tool-kit/            # Shared CLI + JSON schema + MCP stdio framework (no heavy deps)
  vulcanus-ort/                 # Shared dynamic libonnxruntime loader + HF model cache helper
  vulcanus-redact-rs/           # Rust port of packages/vulcanus-redact (regex + ONNX)
  vulcanus-gateway/             # Standalone bin: vulcanus-gateway (MCP proxy + search)
  vulcanus-memory/              # Standalone bin: vulcanus-memory (SQLite FTS5 + vectors + redact)
  vulcanus-charts/              # Standalone bin: vulcanus-charts (Vega-Lite HTML + PNG via vl-convert-rs)
  vulcanus-algo/                # Standalone bin: vulcanus-algo (graphs, spatial, routing, string/data)
  vulcanus-math/                # Standalone bin: vulcanus-math (linear algebra, stats, FFT, LP/MIP/convex)
  vulcanus-ml/                  # Standalone bin: vulcanus-ml (Polars + Linfa + LightGBM/XGBoost)
apps/
  mcp/                          # Kept in Python (uv): 15 ONNX/LiteRT/MLX media & NLP models (opt-in)
  vulcanus-macos/               # Native SwiftUI client (bundles gateway + memory; installs rest on demand)
  vulcanus-ui/                  # Tauri + React client (bundles gateway + memory; installs rest on demand)
skills/
  chart-selection/
  algorithms/                   # New skill paired with vulcanus-algo
  math-optimization/            # New skill paired with vulcanus-math
  tabular-ml/                   # New skill paired with vulcanus-ml
```

### Workspace release profile (size-optimized)

```toml
# crates/Cargo.toml
[profile.release]
opt-level = "s"       # optimize for small binaries while keeping strong perf
lto = "thin"          # dead-code elimination across crates
codegen-units = 1
strip = "symbols"
panic = "abort"
```

### Target footprint & distribution model

| Artifact | Kind | Bundled with Desktop? | Target Binary Size | Startup | External Runtime |
|---|---|---|---:|---:|---|
| `vulcanus-gateway` | MCP server | **Yes** | ~4–8 MB | <5 ms | Optional shared `libonnxruntime` (only if embeddings enabled) |
| `vulcanus-memory` | MCP server (direct) | **Yes** | ~5–10 MB | <5 ms | Optional shared `libonnxruntime` (falls back to FTS5) |
| `vulcanus-algo` | CLI | Opt-in / modular download | ~2–5 MB | <5 ms | None |
| `vulcanus-math` | CLI | Opt-in / modular download | ~5–10 MB | <5 ms | None |
| `vulcanus-charts` | CLI | Opt-in / modular download | ~50–65 MB* | ~30–60 ms | None (self-contained) |
| `vulcanus-ml` | CLI | Opt-in / modular download | ~20–35 MB | <15 ms | Optional shared `libonnxruntime` |
| Shared `libonnxruntime` | Dynamic lib | Downloaded once on demand | ~40–60 MB | — | Shared by `gateway`, `memory`, `ml` |
| `apps/mcp` | MCP server | Opt-in (`uv`) | ~650 MB venv + HF weights | lazy | `uv` + Python 3.13 |

*\*`vulcanus-charts` embeds V8 via `vl-convert-rs` to produce 100% identical offline HTML and headless PNG with zero browser dependency. Still ~10× smaller than the current 617 MB Python venv and eliminates the 2 s CLI startup lag.*

Every standalone binary ships in GitHub Releases as an independent archive containing:
- the executable (`vulcanus-<name>`),
- its manifest (`vulcanus-capability.json` or `vulcanus-mcp.json`),
- its static tool catalog (`catalog.json`, for MCP capabilities),
- its companion skill folder (`SKILL.md`), and
- SHA-256 checksums.

Standalone users (Claude Code, Codex, OpenCode without the desktop app) can install a single capability (e.g., `vulcanus-algo`, 3 MB) via Homebrew / release binary / `cargo install`. Desktop users get `gateway` + `memory` out of the box and can install/uninstall any other capability from **Capabilities and skills** without rebuilding the app.

---

## 4. Component designs

### 4.1 `vulcanus-tool-kit` (Rust equivalent of `mcp-toolkit`)

Replaces the Python toolkit for all Rust capabilities. Keeps dependencies minimal (`clap`, `serde`, `serde_json`, `schemars`, `thiserror`; `tokio` + MCP stdio behind an `mcp` Cargo feature flag so CLI-only binaries don't pull async networking).

- Uniform `Tool` trait:
  ```rust
  pub trait Tool {
      type Args: DeserializeOwned + JsonSchema;
      type Output: Serialize + JsonSchema;

      fn name(&self) -> &'static str;
      fn description(&self) -> &'static str;
      fn run(&self, args: Self::Args) -> Result<Self::Output, ToolError>;
  }
  ```
- Standard CLI contract (matching `docs/adding-a-cli.md`):
  - `<bin> list` — lists operations and descriptions (instant, zero heavy init).
  - `<bin> <op> --help` — auto-generated flags + schema help.
  - `<bin> <op> --json '{...}'` — structured input for nested arguments, with individual flags overriding JSON fields.
  - `<bin> catalog` — emits JSON `catalog.json` (MCP `Tool` definitions) at build or install time for static gateway indexing.
  - Machine-readable JSON on `stdout`, diagnostics/progress on `stderr`, exit codes `0` (ok), `1` (runtime error), `2` (invalid args).

### 4.2 `vulcanus-ort` (Shared dynamic ONNX Runtime)

- Wraps the `ort` crate with `load-dynamic` so `libonnxruntime` is **not** statically duplicated inside `vulcanus-gateway`, `vulcanus-memory`, and `vulcanus-ml`.
- Resolution order:
  1. `VULCANUS_ORT_DYLIB` env var,
  2. `<vulcanus_data_dir>/runtime/libonnxruntime.{dylib,so,dll}`,
  3. System library search path.
- If `libonnxruntime` is absent or `--no-embeddings` is passed, `gateway` and `memory` degrade gracefully to BM25 / SQLite FTS5 rather than failing.
- Supports CoreML EP on macOS arm64 (or CPU EP everywhere) cleanly.

### 4.3 `vulcanus-gateway` (Rust MCP gateway with lazy downstream startup)

Replaces `packages/mcp-toolkit`'s `mcp-gateway` binary.

Key behavioral upgrades over the current Python gateway:
1. **Static/cached tool catalogs (no eager downstream booting):**
   - Each MCP manifest (`vulcanus-mcp.json`) can point to a static `catalog.json` (generated at build time for first-party servers) or cache the discovered catalog on first connect in `<data_dir>/cache/catalogs/<id>.json`.
   - Dynamic cache keys incorporate the full server configuration (`command`, `args`, relevant `env`, or `url`) in addition to the target binary's mtime/hash so configuration or binary changes automatically invalidate stale entries.
   - Cached catalogs remain valid across turns (preserving lazy startup with **<10 ms** indexing and zero downstream spawns) and refresh on configuration/binary change, TTL expiry for remote/third-party servers, an explicit **Refresh** in Capabilities settings, or a `tools/list_changed` notification once a server is running.
2. **Lazy downstream spawn on first `call_tool`:**
   - Downstream MCP servers (such as `apps/mcp`) are only spawned when the agent actually invokes `call_tool` targeting that namespace.
   - If a server lacks a cached catalog (e.g., an external user-provided third-party MCP in `servers.json`), `vulcanus-gateway` connects to uncached servers **in parallel** (`tokio::join!` / `JoinSet`) instead of sequentially, then caches their catalogs.
3. **Lightweight search:**
   - Built-in pure-Rust BM25 (zero LLVM/numba!) fused via RRF with optional embeddings (`intfloat/multilingual-e5-small` via `vulcanus-ort`, loaded lazily in a background thread only after `list_tools` / `search_tools`).
   - Preserves exact MCP 2026-07-28 proxy semantics (`search_tools`, `call_tool`, `mcp-toolkit://catalog` compatibility, `--mode proxy|dynamic|both`, `--no-embeddings`).

### 4.4 `vulcanus-memory` (Rust port of `apps/memory-mcp`)

Ports `apps/memory-mcp` directly while preserving 100% SQLite database compatibility (existing user `memory.db` files work unchanged without migration).

- **Storage:** `rusqlite` with bundled SQLite + FTS5 (`memories`, `entities`, `entity_aliases`, `memory_entities`, `meta` schema identical to `apps/memory-mcp/src/memory_mcp/store.py`).
- **Recall:** FTS5 keyword search + SIMD/dot-product cosine similarity over stored float32 embedding BLOBs + RRF fusion + entity-graph traversal + exponential decay.
- **Embeddings:** `all-MiniLM-L6-v2` via `vulcanus-ort` (loaded lazily in background; FTS5-only fallback when unavailable).
- **Redaction (`vulcanus-redact-rs`):** Ports `packages/vulcanus-redact` (deterministic regex validators + ONNX span model via `vulcanus-ort`) and verifies output parity against `apps/mcp/tests/test_redact.py` and `test_redact_deterministic.py`.
- **Direct MCP interface:** Keeps all 7 tools (`memory_remember`, `memory_recall`, `memory_update`, `memory_forget`, `memory_consolidate`, `memory_explore`, `memory_entity`) and `memory_protocol` prompt directly exposed (unchanged desktop contract).

### 4.5 `vulcanus-charts` (Rust + Vega-Lite via `vl-convert-rs`)

Replaces `apps/charts-mcp` (617 MB Python venv, 2.05 s startup, dual Plotly/Matplotlib renderers).

- **Rendering engine:** [`vl-convert-rs`](https://github.com/vega/vl-convert) (Vega-Lite + Vega compiler/renderer).
  - HTML output: `vegalite_to_html(..., HtmlOpts { bundle: true, .. })` inlines the Vega/Vega-Lite JS runtime (no external CDN scripts); combined with the resource rules below, the generated HTML is self-contained and offline-ready inside Vulcanus's sandboxed board webview.
  - PNG/SVG/PDF output: `vegalite_to_png(..., PngOpts { scale: Some(2.0), .. })` → **pixel-identical** to the interactive HTML, rendered headlessly with no browser.
- **Data loading & transforms:** `csv` + `serde` + `statrs` (or `polars` if needed for larger CSVs) for column validation, aggregation (`sum`, `mean`, `min`, `max`), OLS/LOWESS trendlines, binning, and KDE curves.
- **Custom chart escape hatch:** Replaces `charts run script.py` with:
  ```sh
  vulcanus-charts render --spec chart.vl.json --out output/custom [--png] [--theme dark]
  ```
  Accepts any full Vega-Lite or Vega JSON specification (facets, multi-panel, dual y-axes, layered annotations) and outputs matching bundled HTML + optional PNG. Before rendering, `vulcanus-charts` inspects spec resource references: local data files inside the working folder (`data.url`) are inlined as embedded data values, while remote/external URLs (`http://`, `https://`, external image/font/plugin URLs) are rejected with a clear error (and `vl-convert-rs` network fetching is disabled) so rendered HTML never depends on external resources.
- **Chart catalog parity (all 15 families from `skills/chart-selection/SKILL.md`):**
  - Native Vega-Lite specs: `scatter` (2D), `bubble` (2D), `line` (straight/spline/step/area/stacked), `bar` (grouped/stacked/relative/horizontal), `pie`/`donut`, `error_bar`, `box`, `histogram`, `distplot` (histogram + KDE/normal + rug), `2d_histogram`, `heatmap`, `imshow`, `log`, `contour` (precomputed iso-contours / density grid rendered as Vega-Lite/Vega geoshape/rect/line layers), `ternary` (barycentric coordinate transform to 2D simplex axes in Vega-Lite).
  - **3D scatter/bubble note:** Vega-Lite is 2D. Decide during Phase 3 whether to (a) drop 3D scatter/bubble (note `skills/chart-selection/SKILL.md` already cautions against 3D overlap) or (b) project 3D scatter/bubble interactively in a tiny optional ECharts/Vega template.

### 4.6 New modular Rust capabilities (`algo`, `math`, `ml`)

All three follow the **CLI + Skill** architecture (zero idle RAM, zero startup overhead when unused):

1. **`vulcanus-algo`** (~2–5 MB, CLI + `skills/algorithms/SKILL.md`):
   - **Crates:** `petgraph` (shortest path, MST, max flow, topological sort, SCC, community detection), `geo` + `rstar` (spatial indexing, convex hulls, nearest neighbors, polygon ops), `rayon` (parallel batching), `strsim` / `aho-corasick` (fuzzy/exact string matching), combinatorial & scheduling helpers.
   - **I/O:** JSON / JSONL / CSV files relative to working folder.
2. **`vulcanus-math`** (~5–10 MB, CLI + `skills/math-optimization/SKILL.md`):
   - **Crates:** `faer` or `nalgebra` (dense/sparse linear algebra, SVD, eigendecomposition, least squares), `statrs` (hypothesis tests, distributions, confidence intervals), `rustfft` / `realfft` (spectral analysis, filtering), `good_lp` + `highs` (linear & mixed-integer programming), `clarabel` (convex quadratic/conic optimization), `meval` / `fasteval` (safe expression evaluation & numerical root-finding/integration).
   - *(Note: if deep symbolic algebra like `SymPy` is needed later, add it as a separate optional capability rather than bloating `vulcanus-math`.)*
3. **`vulcanus-ml`** (~20–35 MB, CLI + `skills/tabular-ml/SKILL.md`):
   - **Crates:** `polars` (fast CSV/Parquet ETL, feature prep, profiling), `linfa` (`linfa-linear`, `linfa-clustering`, `linfa-reduction`, `linfa-trees`, `linfa-preprocessing`), native bindings to **LightGBM** / **XGBoost** (C++ engines underneath—faster than Python wrappers), cross-validation & metrics (ROC-AUC, F1, RMSE, confusion matrix, feature importance), model export (`.json` / `.onnx`), and inference via `vulcanus-ort`.
   - Outputs structured JSON reports + CSV predictions + optional Vega-Lite specs for `vulcanus-charts` (ROC curves, residuals, feature importance plots).

### 4.7 Keeping `apps/mcp` lean in Python (the one Python capability)

`apps/mcp` stays in Python (`uv`) because it already ships 15 tested audio/video/image/text pipelines across ONNX Runtime, LiteRT, and Apple Silicon MLX (`onnx2mlx` + `onnxruntime-ep-mlx`), and its dominant cost is the ~1.8 GB of Hugging Face weights rather than Python itself.

Targeted cleanup for `apps/mcp` & `packages/mcp-toolkit`:
1. **Remove `bm25>=0.3.16`** from `packages/mcp-toolkit/pyproject.toml` (immediately removes `numba` + `llvmlite` = **-147 MB** from `apps/mcp` and every Python project). Replace with ~30 lines of pure-Python BM25.
2. **Split `packages/mcp-toolkit` into extras:**
   - base: `pydantic` only (for `Tool` and `run_cli`)
   - `[mcp]`: `mcp`, `httpx2`
   - `[gateway]`: `fastembed`, `numpy` (only needed when running Python `mcp-gateway` standalone outside the desktop app)
3. **Add `catalog.json` export** to `apps/mcp` (e.g., `vulcanus catalog > catalog.json`) so `vulcanus-gateway` indexes all 18 model tools statically without spawning Python until a tool is actually called.
4. **Add idle model eviction** (configurable TTL, e.g. `VULCANUS_IDLE_UNLOAD_SECONDS=600`) to `Tool` / `apps/mcp/src/vulcanus/mcp/tools/audio/shared.py` so long-lived sessions release Voz/Clips/etc. from RAM after inactivity.

### 4.8 Desktop host supervisor & lifecycle upgrades

Applies to both `apps/vulcanus-ui/src-tauri/src/host.rs` (Linux/Windows) and `apps/vulcanus-macos/VulcanusKit/Sources/VulcanusCore/Host/HostSupervisor.swift` (macOS):

1. **Keep warm MCP servers alive across turns (connection multiplexing / pooling):**
   - Currently, every Claude Code / OpenCode message spawns a new harness → spawns new `vulcanus-gateway` + `vulcanus-memory` + downstream MCPs → kills them when the turn finishes.
   - Instead, `HostSupervisor` keeps a single warm instance of `vulcanus-gateway` and `vulcanus-memory` per logical workspace/capability config (with an idle shutdown timer, e.g., 10–15 min after the last turn).
   - Bridge connections from each turn attach to the warm MCP process (or a lightweight stdio multiplexer inside `vulcanus-gateway` / `vulcanus-memory`), turning per-turn MCP startup from seconds into **~1 ms** and keeping loaded models warm across follow-up messages!
2. **Modular on-demand capability installer (Capabilities UI):**
   - Extend the manifest schema (`vulcanus-capability.json`) with an optional `install` metadata block (GitHub release asset template + SHA-256 manifest + optional `requiresRuntime: ["onnxruntime"]`).
   - Capabilities discovered from bundled manifests can show three states: **Installed (enabled/disabled)**, **Available to install** (1-click download & checksum verification into `<data_dir>/bin/` + `<data_dir>/capabilities/`), or **Unavailable** (missing prerequisite such as `uv` for `apps/mcp`).
   - Existing checkout-based dev discovery (`apps/*`, `crates/*`) continues to work seamlessly alongside installed release binaries.

---

## 5. Phased migration plan

Each phase is shippable and independently verifiable; nothing breaks mid-migration.

### Phase 0 — Immediate Python diet & quick wins (1–2 days)
- **Scope:**
  - Replace `bm25>=0.3.16` in `packages/mcp-toolkit/pyproject.toml` and `packages/mcp-toolkit/src/mcp_toolkit/search.py` with pure-Python BM25.
  - Move `fastembed` and `mcp` into optional extras in `packages/mcp-toolkit/pyproject.toml`; update `apps/mcp/pyproject.toml` and `apps/charts-mcp/pyproject.toml` accordingly.
  - Defer heavy scientific imports (`pandas`, `plotly`, `matplotlib`, `scipy`, `statsmodels`) inside `Tool.run()` in `apps/charts-mcp` so `charts list` / `--help` become fast immediately while the Rust replacement is built.
  - Parallelize downstream connections (`asyncio.gather`) in `packages/mcp-toolkit/src/mcp_toolkit/main.py` and add idle model unloading in `apps/mcp`.
- **Verification:**
  - `pytest` passes across `packages/mcp-toolkit`, `apps/mcp`, `apps/memory-mcp`, `apps/charts-mcp`.
  - Measure `.venv` sizes (`apps/mcp` drops ~150 MB; `apps/charts-mcp` drops ~250 MB) and `charts list` startup (<200 ms).

### Phase 1 — Rust workspace foundation + `vulcanus-gateway`
- **Scope:**
  - Create `crates/Cargo.toml`, `crates/vulcanus-tool-kit`, `crates/vulcanus-ort`, and `crates/vulcanus-gateway`.
  - Implement static/cached `catalog.json` loading, lazy downstream server spawn on first `call_tool`, parallel fallback for uncached third-party MCPs, BM25 + optional dynamic `ort` embeddings, and MCP 2026-07-28 proxy protocol.
  - Add `catalog` subcommand to `apps/mcp` and generate `apps/mcp/catalog.json`.
  - Wire desktop discovery (`apps/vulcanus-ui/src-tauri/src/harness/mcp.rs` and `apps/vulcanus-macos/.../Capabilities.swift`) to prefer `vulcanus-gateway` binary when present (fallback to `uv run mcp-gateway` during transition).
- **Verification:**
  - Port gateway integration tests from `packages/mcp-toolkit/tests/test_gateway_integration.py` and `test_search.py`.
  - Verify starting a Claude Code turn with `apps/mcp` enabled does **not** spawn Python until `call_tool` invokes a `vulcanus__*` tool.
  - Verify `vulcanus-gateway` binary size (<10 MB) and cold start (<10 ms).

### Phase 2 — `vulcanus-memory` + `vulcanus-redact-rs`
- **Scope:**
  - Implement `crates/vulcanus-redact-rs` (deterministic regexes + ONNX span inference via `vulcanus-ort`) and validate against existing redaction fixtures/tests.
  - Implement `crates/vulcanus-memory` (`rusqlite` + FTS5 + vector recall + entity graph + all 7 direct MCP tools + `memory_protocol` prompt).
  - Switch desktop bundling scripts (`apps/vulcanus-macos/scripts/bundle-resources.sh`, `apps/vulcanus-ui/scripts/prepare.ts`) to bundle `vulcanus-gateway` and `vulcanus-memory` binaries.
- **Verification:**
  - Run `apps/memory-mcp/evals/memory_eval.py` and test suite scenarios against `vulcanus-memory` over MCP stdio.
  - Open an existing Python-created `memory.db` with `vulcanus-memory` and verify lossless recall/update/consolidate.
  - Retire `apps/memory-mcp` once parity is confirmed.

### Phase 3 — `vulcanus-charts` (Rust + `vl-convert-rs`)
- **Scope:**
  - Implement `crates/vulcanus-charts` with `vl-convert-rs` producing bundled offline HTML (`bundle: true`) and identical headless PNG (`--png`).
  - Implement all chart subcommands + `vulcanus-charts render --spec <file.vl.json>` (replacing `charts run script.py`), inlining local workspace `data.url` files and rejecting external/remote resource URLs with a clear error.
  - Update `skills/chart-selection/SKILL.md` to direct agents to the app's resolved CLI prefix (`<cli> list`), using `render --spec` for custom multi-panel/faceted charts when `vulcanus-charts` is active while keeping the `run script.py` fallback instructions usable when discovery selects `apps/charts-mcp` (removing the `run script.py` guidance when `apps/charts-mcp` is retired in Phase 4).
  - Wire desktop discovery to prefer `vulcanus-charts` when installed on `PATH` or built in a checkout, while keeping `apps/charts-mcp` as an explicit transition fallback so fresh installs remain functional until the Phase 4 modular installer ships `vulcanus-charts` binaries.
- **Verification:**
  - Visual and automated tests verifying every chart type outputs valid offline HTML (zero external URLs) and valid PNG bytes, plus explicit tests for `render --spec` confirming local workspace data files are inlined and external URLs are rejected with a clear error.
  - Run desktop board preview tests (Tauri + macOS SwiftUI `SandboxedWebView`) for both HTML and PNG cards.
  - Validate `vulcanus-charts` end-to-end on Claude Code, Codex, and OpenCode; retire `apps/charts-mcp` and switch the default bundled manifest to `vulcanus-charts` once Phase 4's modular release installer is in place.

### Phase 4 — Host supervisor warm sessions & modular capability installer
- **Scope:**
  - Upgrade `HostSupervisor` (Rust + Swift) to keep warm MCP processes (`vulcanus-gateway`, `vulcanus-memory`) alive across turns with an idle timeout, instead of respawning per turn.
  - Add release CI workflow building per-capability standalone artifacts (`vulcanus-{gateway,memory,charts,algo,math,ml}`) for `darwin-arm64`, `linux-x64`, `linux-arm64`, and `windows-x64` with SHA-256 manifests.
  - Add 1-click download/verify/install/uninstall in the desktop Capabilities UI (plus shared `libonnxruntime` on-demand download when an embedding/ONNX capability is enabled).
- **Verification:**
  - Multi-turn Claude Code and OpenCode sessions reuse warm `vulcanus-gateway` and `vulcanus-memory` PIDs.
  - Fresh desktop install works out of the box with bundled `gateway` + `memory`, and installs `vulcanus-charts` / `vulcanus-algo` on demand without `uv` or Python installed.

### Phase 5 — New modular capabilities (`vulcanus-algo`, `vulcanus-math`, `vulcanus-ml`)
- **Scope:**
  - Build and release each crate independently with its own `vulcanus-capability.json` and `skills/<name>/SKILL.md`:
    1. `vulcanus-algo` (graphs, routing, spatial geometry, matching, scheduling)
    2. `vulcanus-math` (linear algebra, statistics, FFT, LP/MIP/convex optimization)
    3. `vulcanus-ml` (Polars ETL/profiling, Linfa, LightGBM/XGBoost training/evaluation, ONNX inference)
- **Verification:**
  - Standalone CLI tests (`list`, `--help`, JSON stdout, stderr diagnostics, exit codes) + end-to-end desktop harness tests for each capability.

---

## 6. Risks, trade-offs, and open questions

- **`vl-convert-rs` binary size (~50–65 MB) & build time:** Embedding V8 (`deno_core`) makes `vulcanus-charts` noticeably heavier than the other Rust binaries (~3–10 MB), though still ~10× smaller than the current 617 MB Python venv and with 100% HTML↔PNG parity. Keep `vulcanus-charts` modular/opt-in so users who don't need charts never download it.
- **3D charts (`scatter_3d`, `bubble_3d`):** Vega-Lite is 2D. Confirm before Phase 3 whether to drop 3D scatter/bubble or support them via an embedded ECharts/Plotly JSON template for HTML.
- **Dynamic `libonnxruntime` packaging & signing:** On macOS, downloaded dynamic libraries must be notarized/signed or loaded cleanly without Gatekeeper quarantine issues; on Linux, match glibc baseline across distros (prefer official ONNX Runtime release binaries with SHA-256 pins, matching the existing `prepare-uv.sh` / `prepare-sandbox.ts` verification pattern).
- **LightGBM / XGBoost native toolchains in `vulcanus-ml`:** Both compile C++ code (CMake/OpenMP) in CI; pin build toolchains per OS target and consider shipping `vulcanus-ml` after `vulcanus-algo` and `vulcanus-math` validate the cross-OS release pipeline.
- **Symbolic math & custom PyTorch scripting:** If future workflows genuinely need arbitrary `SymPy` or PyTorch scripts, add a separate opt-in Python capability later rather than weakening the lean native core.
