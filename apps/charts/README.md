# vulcanus-charts

The Bun/TypeScript charts capability: self-contained offline HTML (Vega-Lite, zero external URLs) and identical headless PNG (`--png`, resvg), plus `render --spec` for custom Vega-Lite charts. It replaced the Python `charts-mcp` port, which has been removed.

**Skill:** `skills/chart-selection/SKILL.md`. The capability is a CLI (never MCP); the desktop finds `vulcanus-charts` on PATH or runs this checkout with `bun`.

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
│   ├── tools/<name>.ts        # one per chart family (15); tools/scatter3d.ts draws the 3d scatter as a Vega spec
│   ├── stats.ts               # OLS, LOWESS, Gaussian KDE, box statistics
│   ├── tools/grid.ts          # matrix/grid/binning helpers (heatmap, imshow, 2D hist, contour)
│   └── toolkit.ts             # zod schema builder + chartResult schema
├── tests/
│   ├── tools.test.ts          # all 15 tools render HTML+PNG
│   ├── render-cmd.test.ts     # render --spec: inlining + rejection
│   ├── self-containment.test.ts  # no external refs in HTML
│   ├── stats.test.ts          # trendline / KDE / box statistics vs numpy, statsmodels, scipy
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

## Contract

The tool names, argument names, stdout JSON, exit codes and error shapes are those of the retired Python port, and every option it had is supported:

- **Trendlines** (`trendline: ols | lowess`): one dashed line per legend group (groups of 3+ points); OLS as numpy's `polyfit`, with the equation and R² in the tooltip, LOWESS as statsmodels (frac 2/3, 3 robust iterations).
- **distplot** curves: `kde` (the default; scipy's `gaussian_kde`, Scott's rule) or `normal`, scaled to the histogram's normalisation.
- **3D scatter** (`z`): Vega-Lite is 2D, so it is a raw Vega spec that projects the points and an axes box; drag rotates it in the HTML, the PNG shows the starting angle. Trendlines are 2D only.
- **pie** `pull`: every slice moved out by a fraction of the radius; slices run clockwise from 12 o'clock, as plotly's do.
- **box** `notched` (median ± 1.57·IQR/√n) and `boxmean` (a dashed mean line), with whiskers at 1.5 IQR and outliers per group.
- **ternary** uses a barycentric projection (points + triangle outline + corner labels).
- **`charts run script.py`** became `render --spec <file.vl.json>` (local `data.url` inlined; remote URLs rejected).
- Outputs are offline HTML + PNG; no Python, no headless browser.

## Development

```sh
bun install
bun test          # tools, statistics, render --spec, self-containment
bunx tsc --noEmit
```

`tests/stats.test.ts` pins the statistics to values computed with numpy, statsmodels and scipy, so the curves match what the Python port drew.

## Manual board-preview verification

The tests prove the CLI contract; the board preview is visual. On a machine with a running desktop (Tauri app on macOS/Windows/Linux, or the SwiftUI app on macOS):

1. `bun install` in `apps/charts` (dev checkout) — discover via `<repo>/apps/charts` (desktop finds it through the dev-checkout path; no PATH install needed).
2. In a chat, ask for a bar chart from a CSV (e.g. `charts generate_bar_plot --dataset data.csv --out chart --title "Monthly revenue"`).
3. Confirm:
   - the output file is listed on the board;
   - the interactive HTML loads inside the sandboxed web view (`connect-src 'none'`, inline scripts allowed) — tooltips, axes and legends render;
   - with `--png`, the optional PNG renders alongside as a picture card;
   - the HTML file opens dark/transparent backgrounds if the user requests (`backgroundColor`).

Automated evidence is in `tests/self-containment.test.ts` (no external `src`/`href` references in the HTML) and `tests/tools.test.ts` (HTML + PNG produced, PNG byte-valid). Run both with `bun test`.
