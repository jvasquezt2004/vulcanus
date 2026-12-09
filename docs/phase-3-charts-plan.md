# Phase 3 Plan — `vulcanus-charts` (Bun + Vega-Lite)

**Status:** done (commit series on the `migration` branch). Each step is independently verifiable; each gets one commit and its box checked below.

**Goal:** Port the charts CLI (`apps/charts-mcp` → `apps/charts`, `vulcanus-charts`) to Bun/TypeScript, producing self-contained interactive HTML (Vega-Lite, no external URLs) and an identical headless PNG (`--png`, resvg), with `render --spec` replacing `charts run script.py`. The `charts` capability stays a **CLI** (never routed as an MCP server), keeps the exact same tool names, argument names and CLI contract as the Python port, and the desktop prefers the Bun port via the same discovery pattern used for `vulcanus-memory` — PATH, dev checkout, then Python fallback. Both desktops wire this up in step 6.

---

## 0. Baseline: Phase 2 done (as of this plan)

- `packages/vulcanus-kit` v0.2: direct-MCP lifecycle (`direct-server.ts`, `direct-tool.ts`, `startup.ts`, `text.ts`, `meta.ts`) — used by memory; the CLI contract is **not yet in the kit** (tasks registered in phase-2's "intentionally not in kit" section, which is this phase's step 1).
- `packages/vulcanus-ort`: lazy embedder (MiniLM) — not needed for charts.
- `apps/memory`: complete Bun port — package.json/test/mock infrastructure (`bun test`, direct CLI wiring with `run()`/`main()`) is the exact template `apps/charts` follows.
- Both desktops already have the Bun-discovery pattern for `memory` (PATH → dev checkout via bun → Python fallback), and both CLI kinds (`cli` manifests) already carry the same discovery for the Python charts server. Phase 3 reuses both.
- `apps/charts-mcp` (Python): 15 tools, lazy import, `run_cli` CLI contract (`list`/`<tool> --help`/`<tool>` flags/`catalog`/`run`), `--json` support, exit codes 0/1/2, plotly HTML + matplotlib PNG, one JSON result on stdout via `{html_path, image_path}`.

What's **missing** (the gap this phase closes):

| Gap | Why it blocks the port |
|---|---|
| No CLI contract in the kit | The Bun port can't reuse `run_cli`'s parser/output/error-boundary semantics without a kit v0.3. Today each TS app re-wires everything (`apps/memory` grew its own — charts needs it shared) |
| No charts app | `apps/charts` does not exist |
| No Vega-Lite pipeline | plotly cannot run in Bun; the HTML must be generated another way |
| No offline HTML + PNG path | matplotlib is Python-only; `@resvg/resvg-js` needs Vega-generated SVG + fonts |
| No desktop wiring for the Bun port | Both desktops only know the Python charts server today |

---

## Architecture decisions (locked)

1. **CLI-first, no MCP server.** `vulcanus-charts` is a CLI capability (`vulcanus-capability.json`, `kind: "cli"`), exactly like the Python port. There is no MCP server in the Bun port; `apps/charts-mcp` (both manifests) stays as the explicit fallback. The desktop keeps choosing the CLI manifest over the legacy MCP one (already the rule).
2. **Vega-Lite drives HTML; resvg drives PNG.** `render --spec`/`generate_*` commands produce Vega-Lite specs, compile them with Vega-Lite, embed Vega-Lite+Vega (bundled, offline) in a self-contained HTML file — like plotly's `write_html`, but since the app is offline, the entire JS bundle (vega, vega-lite, embedded) is inlined. This replaces the plotly pipeline for HTML. The headless PNG is the same evaluated SVG rendered with `@resvg/resvg-js`. No headless browser, no network.
3. **CLI contract parity, not internal-call parity.** The Bun port must match the Python CLI's *surface* — tool names, argument names, CLI flags, stdout JSON, error message shapes, exit codes (0 success, 1 failure, 2 argument error), `--json`/`--help`/`list`/`catalog`/extra-commands support — not the internal figure layout. Visual parity of the PNGs is verified with tolerance, not bit-for-bit, because two renderers differ in path/stroke control.
4. **3D charts dropped in the Bun port.** Vega-Lite cannot render 3D. The Python `z` parameter is rejected with a clear error (`use the Python fallback (apps/charts-mcp) for 3d charts`), with the chart-selection skill pointing at the fallback during transition. Keeping a 3D path in the Bun port would mean embedding a plotly.js HTML template — which would defeat the deterministic/offline premise of this phase. Keep 3D parity in the fallback, not here.
5. **Ternary via barycentric projection.** Vega-Lite has no ternary mark, but ternary plots are projectable: compositional data is normalized and plotted as an inset 2D scatter in a triangle frame (standard barycentric → Cartesian transform). Implement with a triangle outline drawn as line marks + scatter points. Documented as visually-approximate; parity test asserts axis composition labels (a/b/c corners) + point count, not geometric identity.
6. **Distributional curves approximate, not identical.** `generate_distplot` (histogram + KDE/normal curve) and trendline lowess: the Python port uses SciPy's lowess (spline-like local fit) and KDE. The Bun port keeps histogram bins + normal curve (matched band) via a calculated line; lowess and KDE are **dropped** in the port — the deterministic, parity-testable surface stays (bins + normal fit), with stderr warning notes. The fallback keeps lowess/KDE/scipy for the full effect.
7. **`render --spec` replaces `charts run script.py`.** Arbitrary Python is gone from the Bun port. The agent's custom spec is `--spec <file.vl.json>`, inlined local `data.url`, remote URLs rejected with a clear error. This keeps the port honest: anything the agent can express as Vega-Lite it can render; anything custom it can't, uses the fallback.
8. **Kit v0.3 first, then port.** Step 1 extracts the CLI contract into `packages/vulcanus-kit` (parser + JSON stdout + exit codes + `list`/`--help`/`catalog`), then `apps/charts` dogfoods it — same pattern as Phase 2's kit v0.2. Nothing in `apps/charts` is written before the kit contract exists.
9. **Python fallback unchanged.** `apps/charts-mcp` stays untouched until Phase 4's installer decides on retirement. The desktop keeps route preferring the Bun port; the manifest id and `overrideEnv` (`VULCANUS_CHARTS_PROJECT`) stay identical to the Python side.
10. **CSV parsing is hand-rolled, not a new heavy dependency.** `papaparse`-style parsing is rewritten in-repo (~120 lines): quoted fields, embedded commas/quotes/newlines, CRLF, trailing newline, BOM. Parity test parses the Python fixture CSVs and compares column sets/values. No new runtime dependencies beyond Vega-Lite ecosystem + resvg.

---

## Deliverables

### A. `packages/vulcanus-kit` (kit v0.3)

| New module | Responsibility |
|---|---|
| `cli-parser.ts` | Flag parser mirroring Python `parser()` semantics: one `--<flag>` per arg, `--json` (whole object) + flags precedence, `BooleanOptionalAction` booleans, list-valued flags (`nargs +`), `--help` text with `default:`/`required` annotations |
| `cli-output.ts` | JSON stdout for the tool result, errors to stderr, exit codes (0/1/2), usage text for `list`/`--help`, unknown command handling |
| `cli-contract.ts` | `runCli(name, tools, commands, argv)` — the full Python `run_cli` port: no-args help → 0, `list` (table + stderr hint), `catalog` subcommand (static catalog envelope), `<command>` dispatch, `<tool>` dispatch + ValidationError boundary (2), generic failure boundary (1) |
| `cli-command.ts` | `Commands` registry: extra non-tool commands (e.g. `catalog`, `run`) with `(description, runner)` pairs — mirrors Python's `COMMANDS` dict |

Tests: flag parsing (bool/list/value/JSON precedence), invalid arguments (exit 2 / JSON validation message), unknown command (exit 2), `list` output shape + stderr hint, extra-command dispatch, `catalog` output shape, exit code boundaries. Direct dogfood from `apps/charts`.

### B. `apps/charts` skeleton

Layout mirrors `apps/memory`: `package.json` (deps: `vega`, `vega-lite`, `@resvg/resvg-js`, kit, `zod`), `tsconfig.json`, `README.md`, `src/index.ts` (CLI wiring + `main()`), `src/csv.ts` (parser), `src/cli.ts` (tool registry + extra commands → `runCli`), `src/tools/<name>.ts` (one per chart tool), `src/render/spec.ts` (spec builder), `src/render/html.ts` (offline HTML embed), `src/render/png.ts` (resvg), `src/spec/data.ts` (spec inlining), `vulcanus-capability.json` (kind `cli`, id `charts`, command `vulcanus-charts`, overrideEnv `VULCANUS_CHARTS_PROJECT`), `catalog.json` never (CLI, not routed), tests + fixtures.

### C. Chart render pipeline

1. `csv.ts`: parse the dataset (the Python tool reads it the same way: required columns + numeric checks on the numeric path), same error message shapes.
2. `spec.ts`: build a Vega-Lite spec per tool. Chart families:
   - **Scatter**: `circle` marks, optional `z` (rejected with the 3D error in the port), color resolution (column vs literal), size encoding, hover via `tooltip` encoding, OLS trendline as calculated line, `title`.
   - **Bubble**: `circle` + `size` encoding (area-based; size mode `"area"`).
   - **Line**: `line` mark (`curve` variants: straight/spline/step), optional area (`area` mark) with stack toggle, color resolution, `z` rejected.
   - **Bar**: `bar` mark (column or row), grouped/stacked/overlay/relative modes, aggregation (sum/mean/min/max with `count`), `y`/`x` choice column or literal value.
   - **Pie/donut**: `arc` mark (`innerRadius` for donut), labels via `text` mark (percentage/value), color by category.
   - **Contour**: `contour` mark (filled bands or lines, optional `point density` mode via density aggregation), grid z or points.
   - **Heatmap**: `rect` mark, x/y/z columns (long-form), color scale (`sequential`, or diverging centered on a meaningful reference).
   - **imshow**: `rect` mark over a matrix (x = column labels, y = row labels, color = value), scale (equal aspect or auto).
   - **Ternary**: barycentric projection → `circle` marks on 2D triangle + triangle frame + corner labels.
   - **Log plot**: `log` axis via Vega-Lite `scales: {type: "log"}` on x and/or y.
   - **Error-bar**: `rule` mark with caps (`strokeCap`) + tick extent, scatter/line/bar variants.
   - **Box**: `boxplot` mark with `y` column + optional `x` group, `box` style (medians + quartiles + whiskers + outliers).
   - **Histogram**: histogram bins via `bar` + `bin` transform, aggregation (count/sum/mean/min/max), normalization, optional `color` group + cumulative option.
   - **Distribution plot**: histogram + normal curve (`rule`/`line` calculated from mean/sd) + optional rug via `tick` mark (sparse). Histogram binning identical to Histogram tool.
   - **2D histogram**: `rect` mark + `bin` transforms on both axes, aggregation (count or z).
3. `html.ts`: compile spec via Vega-Lite → embed self-contained HTML (Vega + Vega-Lite JS + spec JSON inline; no network, no external scripts). The "renders offline on the board" invariant is tested by scanning the file for any external `http://`/`https://` reference.
4. `png.ts`: evaluate spec → Vega renderer → rasterize via `@resvg/resvg-js` (`font` options with bundled DejaVu or present local font; `fit` 10×6.5-ish; title/axes/grid/legend as specified).
5. `render` pipeline: `tool.run()` = parse args → load CSV → build spec → write HTML (+ optional PNG) → return `{html_path, image_path}`. Identical to the Python tool contract (JSON stdout).

### D. `render --spec` command

- Extra command in `COMMANDS`: `<cmd> render --spec <file.vl.json> [--out <path>] [--png]`.
- Loads the Vega-Lite spec file. **Data handling**: walks `data` route (object `{url}` or bare string); local `data.url` files are inlined via the same CSV parser (path resolved relative to the spec file directory); remote `http://`/`https://` (and other absolute URI schemes) rejected with a clear error naming the URL. Non-`{url}` data sources (`{values}`) pass through unchanged. `values` arrays passed through as-is.
- Then runs the same render pipeline as the CLI tools (`png` optional, title from spec `title` or fallback).
- Tests: inline happy path (local CSV → spec `values` substituted), remote URL rejection (http/https/ftp/mailto), absolute-path rejection (outside the spec's directory is allowed for local paths — the spec dir is the base; the CLI runs in the agent's working folder, so `render` must accept files anywhere on disk, not just working dir), `--png` and title behavior.

### E. Parity suite

- Golden fixtures: small CSVs + pinned specs; compare Bun output to Python output on the same fixture (HTML structure fingerprint — marks/encodings/titles/colors; PNG — dimensions + pixel-signature window, SSIM-ish tolerance, and required presence of dims).
- CLI parity: `list` output shape (first-sentence text), help output, error messages on missing columns (same shape), exit codes for ok/failure/validation, JSON stdout shape (`{html_path, image_path}`).
- Tests on the actual Python outputs via subprocess + compare against Bun; record exact tolerances (e.g. within a 1.5 pixel RMSD over the PNG windows) rather than demanding bit equality.
- **No visual screenshot tests in CI** (PNG byte-identity across platforms is not achievable); visual review on the board is step-7 manual sign-off.

### F. Desktop wiring

Both desktops mirror `memory`'s discovery (`apps/` walk + PATH + bun dev checkout + Python fallback):
- Tauri: `charts_bun_launch(...)` + `python_charts_launch(...)` (uv `apps/charts-mcp` cwd → command `charts`, fallback). Discovery prefers the Bun port — same rule for `mcp.rs` for the CLI kind (Chrome: CLI branch in `discover()` — args/com/overrideEnv identical to the Python charts server). Extend `runtime_paths` grant work for the Bun dev checkout (same as memory).
- Swift: identical mirror in `Capabilities.swift` (`charts_bun_launch(...)` + `python_charts_launch(...)`), `manifests` loop with `id == "charts"` branch, same order: vulcanus-charts PATH (host) → bun dev checkout → python `charts-mcp` (uv/PATH).
- Both manifests keep id `charts` and overrideEnv `VULCANUS_CHARTS_PROJECT`.
- Tests: PATH → dev-checkout → python-fallback order, CLI-notice prefix matches the bun launch argv, startup-context none (charts is CLI, no startup context), Python fallback still shaped identically to сегодня.

### G. Skill + docs sync

- `skills/chart-selection/SKILL.md`:
  - Replace the "write a Python script" section with `render --spec <file.vl.json>` for custom plots (the Bun port's custom path); keep the "run script.py fallback" paragraph for the Python `charts-mcp` transition case.
  - Note 3D is unsupported in the Bun port (drop z); the skill points the agent to the Python fallback for 3D.
  - Note distplot's lowess/KDE are unavailable in the Bun port.
  - Ternary barycentric rendering note.
  - `<cli> list` / `render --spec --help` invocation wording unchanged (still CLI).
- README: `apps/charts` row (Bun, TypeScript) alongside `apps/charts-mcp`; CLI section mentions `render --spec`; docs: migration doc Phase 3 → DONE with the shape of the parities.
- `CLAUDE.md`: memory/charts mentions; docs/adding-a-cli.md examples updated to `apps/charts` as the canonical Bun CLI example.

---

## Definition of done

- [x] Step 1: kit v0.3 CLI contract (`cli-parser`/`cli-output`/`cli-contract`/`cli-command`) + tests green
- [x] Step 2: `apps/charts` skeleton + CSV parser + arg validation + errors match Python's shapes
- [x] Step 3: Vega-Lite pipeline (HTML) + resvg pipeline (PNG) for all 15 tools — 3D rejected with clear error, ternary via projection, distplot normal-curve approximation, OLS trendline
- [x] Step 4: `render --spec` — local inlining, remote URL rejection, tests green
- [x] Step 5: parity suite + benchmarks (startup and render latency vs Python, HTML self-containment scan, PNG pixel-signature tolerance)
- [x] Step 6: desktop wiring (Tauri + Swift) — PATH → dev checkout → python fallback, route-preference tests green, spawn validation on the board
- [x] Step 7: skill + README + migration doc + CLAUDE.md sync; Phase 3 commit

---

## Risks / decisions needing attention

1. **Dependency weight/offline** — Vega-Lite + Vega runtime bundled inline make HTML ~3M+; resvg ships prebuilt native binaries per platform. Mitigate by keeping the dependency set minimal (`vega`, `vega-lite`, `@resvg/resvg-js`, kit, `zod`) and bundling fonts for resvg (see below).
2. **resvg font handling on minimal Linux/BSD** — `@resvg/resvg-js` needs DejaVu/fonts or a fontDir. Plan: bundle DejaVuSans.ttf + DejaVuSans-Bold.ttf into the `apps/charts` assets and pass `fontDirs` + `defaultFontFamily: "DejaVu Sans"`. DejaVu license is permissible.
3. **Vega-Lite HTML is JS-driven, not SVG-in-HTML** — HTML can never be a static snapshot. The board renders Vega in the sandboxed web view (the board already renders HTML). Interactivity matches Python's plotly HTML closely (axes tooltips and selection). The offline invariant test asserts no external URL references anywhere in the file.
4. **PNG parity vs Python** — two different renderers (matplotlib on one side, vega→resvg on the other) will differ in detail. Sizes/dimensions/title/axes/color balance asserted; pixel-identity not asserted. Color palette matches plotly's default (COLORS constant, unchanged). Acceptable to show "meaningfully identical" PNG in spot-check.
5. **`render --spec` trust contract** — specs are agent-generated code-like AST-shaped files. No security sandboxing; spec files are data; agent's own working folder. Remote-URL rejection is the security boundary (no network access in the board's HTML anyway).
6. **Ternary & distplot parity** — visual/geometric divergence. Tests assert labels + point count, not triangles; distplot normal curve matches the Python fit within tolerance; lowess/KDE/scipy dropped — documented in the skill and migration doc.
7. **Skill-only-CLI nuance** — charts is CLI capability, not MCP. The desktop CLI-notice exposes the command; the pie/arc charts work fine but "render" uses the same pipeline. Keeping the Python `charts-mcp` fallback documented in transition.
8. **No MCP server for charts** — MCP routing is disabled. If a future phase wants to route `charts` through the gateway, that's a separate explicit plan.
9. **`charts run` diverges** — the Python `charts run` command remains in the Python port but the Bun port drops it in favor of `render --spec`. Skill wording keeps the callout check.
10. **`z` parameter** — dropped cleanly rather than mis-rendered; rejection is explicit and tested.

**Explicitly NOT in Phase 3**

- Toolkit MCP server for charts (no).
- Python-side retirement (Phase 4).
- Bundled bun runtime / modular installer / Homebrew (Phase 4).
- 3D charts in the TS port (fallback only).
- lowess/KDE/scipy in the TS port (fallback only).
- Neural/dataviz pipeline for anything beyond Vega-Lite + resvg.
- `scr`-style custom-python run in the TS port (`render --spec` replaces it).
- All other CLI capabilities (audio/video/image/text) — separate ports.

---

## Steps (each commits separately)

| # | Step | Gate |
|---|------|------|
| 1 | Kit v0.3 CLI contract | kit tests green (parser, output, contract) |
| 2 | `apps/charts` skeleton + CSV parser + arg validation | charts tests green for CSV + validation errors |
| 3 | Vega-Lite pipeline (HTML) + resvg pipeline (PNG), all 15 tools | every tool renders a fixture into HTML+PNG, offline scan green |
| 4 | `render --spec` | inlining + rejection tests green |
| 5 | Parity + benchmarks (startup, render latency, PNG tolerance) | benchmark log + Bun tests |
| 6 | Desktop wiring (Tauri + Swift) | route-preference tests green; embedded board test via real bun launch |
| 7 | Skill + docs sync + migration doc mark | README accurate; migration doc Phase 3 marked done |
