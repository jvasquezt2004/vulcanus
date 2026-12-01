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
