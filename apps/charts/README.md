# vulcanus-charts

The Bun/TypeScript charts capability (replaces the Python `apps/charts-mcp` port): self-contained offline HTML (Vega-Lite, zero external URLs) and identical headless PNG (`--png`, resvg), plus `render --spec` for custom Vega-Lite charts.

**Skill:** `skills/chart-selection/SKILL.md`. The capability is a CLI (never MCP); the desktop prefers this port on PATH or in a dev checkout, then falls back to `apps/charts-mcp`.

## Layout

```
apps/charts/
├── package.json / tsconfig.json
├── vulcanus-capability.json   # kind: cli, command: vulcanus-charts
├── assets/fonts/              # bundled DejaVuSans.ttf + DejaVuSans-Bold.ttf (OFL license)
├── src/
│   ├── index.ts               # bin entry (shebang → bun)
│   ├── cli.ts                 # TOOLS + render command → kit runCli
│   ├── csv.ts                 # quoted fields, CRLF, BOM, trailing newline
│   ├── data.ts                # shared helpers (colors, resolution, outputs)
│   ├── common.ts              # spec skeleton, dataset loading, renderChart
│   ├── render-cmd.ts          # render --spec command
│   ├── render/html.ts         # Vega-Lite → inline offline HTML
│   ├── render/png.ts          # Vega → SVG → resvg PNG
│   ├── tools/<name>.ts        # one per chart family (15)
│   ├── tools/grid.ts          # matrix/grid/binning helpers (heatmap, imshow, 2D hist, contour)
│   └── toolkit.ts             # zod schema builder + chartResult schema
├── tests/
│   ├── tools.test.ts          # all 15 tools render HTML+PNG
│   ├── render-cmd.test.ts     # render --spec: inlining + rejection
│   ├── self-containment.test.ts  # no external refs in HTML
│   ├── parity.test.ts         # subprocess parity vs the Python port
│   └── fixture.ts
```

## Commands

```sh
vulcanus-charts list                                     # tool catalog
vulcanus-charts <tool> --help                            # flags per tool
vulcanus-charts <tool> --dataset data.csv --out chart --title "T" [--png]
vulcanus-charts render --spec spec.vl.json [--out chart] [--png]
```

stdout is one JSON result per call: `{ html_path, image_path }`. Exit codes: 0 success, 1 execution failure, 2 invalid arguments.

## Contract vs the Python port

Same tool names, argument names, stdout JSON shape, exit codes and error shapes. Differences are deliberate:

- **3D (`z`)** is rejected with a clear error pointing at the Python fallback (Vega-Lite is 2D).
- **distplot** supports bins + normal curve (lowess/KDE dropped; Python fallback keeps them).
- **trendline 'lowess'** rejected; 'ols' supported.
- **ternary** uses barycentric projection (points + triangle outline + corner labels).
- **`charts run script.py`** replaced by `render --spec <file.vl.json>` (local `data.url` inlined; remote URLs rejected).
- Outputs are offline HTML + PNG; no Python, no headless browser.

## Development

```sh
bun install
bun test          # 50+ tests incl. self-containment + Python parity
bunx tsc --noEmit
```

The parity suite (`tests/parity.test.ts`) spawns the Python charts CLI via `uv` for scatter/bar/histogram and asserts the same tool names, output contract and latency profile (it skips gracefully if the Python port is not runnable).

## Manual board-preview verification

The parity suite proves the CLI contract; the board preview is visual. On a machine with a running desktop (Tauri app on macOS/Windows/Linux, or the SwiftUI app on macOS):

1. `bun install` in `apps/charts` (dev checkout) — discover via `<repo>/apps/charts` (desktop finds it through the dev-checkout path; no PATH install needed).
2. In a chat, ask for a bar chart from a CSV (e.g. `charts generate_bar_plot --dataset data.csv --out chart --title "Monthly revenue"`).
3. Confirm:
   - the output file is listed on the board;
   - the interactive HTML loads inside the sandboxed web view (`connect-src 'none'`, inline scripts allowed) — tooltips, axes and legends render;
   - with `--png`, the optional PNG renders alongside as a picture card;
   - the HTML file opens dark/transparent backgrounds if the user requests (`backgroundColor`).
4. For the Python fallback: set `VULCANUS_CHARTS_PROJECT` to a checked-out `apps/charts-mcp` (or install `uv`), restart the desktop, repeat both steps.

Automated evidence is in `tests/self-containment.test.ts` (no external `src`/`href` references in the HTML) and `tests/tools.test.ts` (HTML + PNG produced, PNG byte-valid). Run both with `bun test`.
