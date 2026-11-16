# Charts CLI and MCP

A standalone, local stdio MCP server that generates charts from datasets. It exposes fifteen tools: `generate_scatter_plot` (2d and 3d scatter plots), `generate_bubble_plot` (2d and 3d bubbles), `generate_line_plot` (line, spline, step, area and stacked area charts), `generate_bar_plot` (grouped, stacked, overlay, relative, vertical and horizontal), `generate_pie_plot` (pie and donut), `generate_contour_plot` (filled, lines or point density), `generate_heatmap_plot` (long-format x/y/z), `generate_imshow_plot` (matrix images), `generate_ternary_plot` (scatter and line) `generate_log_plot` (log-axis line and scatter), `generate_error_bar_plot`, `generate_box_plot`, `generate_histogram_plot`, `generate_distplot` and `generate_2d_histogram_plot`, served through a searchable gateway (`search_tools` / `call_tool`) by the shared [mcp-toolkit](../../packages/mcp-toolkit).

## Run

From this directory, use `uv run charts-mcp`. From elsewhere, use an absolute project path:

```sh
uv run --project /absolute/path/to/apps/charts-mcp charts-mcp
```

The project resolves the shared toolkit from `../../packages/mcp-toolkit`, so retain that package in the monorepo. The server communicates over MCP stdio; an MCP client normally starts it. Keep stdout exclusively for MCP traffic.

## Command line

The same tools run as commands, without an MCP client. `charts` is the CLI entry point; no arguments or `--help` prints command help. `charts-mcp` retains the MCP interface with no arguments and also accepts tool subcommands.

```sh
uv run charts list                              # the tools, one line each
uv run charts generate_bar_plot --help          # the arguments of one
uv run charts generate_bar_plot --dataset sales.csv --out out/sales --title "Sales" --x month --y units --png
uv run charts generate_bar_plot --json '{"dataset": "sales.csv", "out": "out/sales", "title": "Sales", "x": "month", "y": "units"}'
uv run charts run my_chart.py sales.csv         # a script of your own, for a chart no tool draws
```

Arguments are the tool's, as `--flags` (underscores become hyphens) or as one `--json` object; flags win when both are given. The result is one line of JSON on stdout. Exit code 0 means done, 1 that the tool failed and 2 that it was called wrongly, with the reason on stderr. `charts run` executes a Python script with plotly, matplotlib, pandas, scipy and statsmodels available: subplots, facets, a second axis and anything else the tools do not cover. From another directory use `uv run --project /absolute/path/to/apps/charts-mcp charts ...`, or install it with `uv tool install --with ./packages/mcp-toolkit ./apps/charts-mcp` from the repository root.

Each command starts a new process, which takes about a second and a half for the libraries. The desktop uses the CLI through `vulcanus-capability.json`; the app gives each harness the resolved invocation, and the `chart-selection` skill explains how to use it. Run `uv sync --project apps/charts-mcp` from the repository root before desktop use. Charts stay outside the desktop MCP gateway. The older `vulcanus-mcp.json` and `charts-mcp` entry point remain for external MCP clients while the CLI route is validated. See [adding a CLI capability](../../docs/adding-a-cli.md) for discovery, packaging and verification.

## Tools

Every tool builds from a CSV and saves an interactive HTML file for rendering in the UI. Pass the path without an extension and it is written next to it (`out.html`). Set `png` to `true` to also get a static image (`out.png`), for an agent that needs to look at the chart or a user who wants an image file; it is off by default. If the data is not a CSV yet, save it to one first (e.g. with pandas) and pass its path.

`generate_scatter_plot`:

- 2d plot by default; add the `z` column for a 3d plot.
- `color`: either the name of a column to color points by, or a CSS color (e.g. `red`, `#ff8800`) applied to every point.
- `size`: name of a numeric column that sets each point's area, with `size_max` capping the largest point. The area is proportional to the value in both outputs; zero and negative values are not drawn.
- `hovername`: name of the column shown at the top of every hover tooltip.
- `trendline`: `ols` (linear) or `lowess` (smooth), 2d only.

`generate_bubble_plot`:

- `size` is required: the numeric column that sets each bubble's area, with `size_max` (default 20) capping the largest bubble.
- 2d by default; add the `z` column for 3d bubbles.
- `color`: a column (a category, or a numeric scale that gets a colorbar) or one CSS color.
- A bubble chart is a scatter plot with the size column required and prominent; use `generate_scatter_plot` when size is only secondary.

`generate_line_plot`:

- `kind` picks the subtype: `line` (straight segments), `spline` (smooth curve), `step` (stepped), `area` (filled to zero) or `stacked_area` (series stacked, needs `color` set to a column).
- `step_shape`: for `step`, one of `hv` (horizontal then vertical, the default), `vh`, `hvh` or `vhv` (the centred variants).
- `smoothness`: for `spline`, 0 to 1.3, applied to the HTML output.
- `color`: a column to draw one line per value, or a CSS color for a single line.
- `markers`, `dash`, `width`, `connectgaps`: points on the line, dash pattern, thickness, and bridging missing y values.
- Rows are joined in file order, matching plotly (it does not reorder either), so sort the CSV first if it is not already ordered.

`generate_bar_plot`:

- `barmode`: `group` (bars side by side, the default), `stack`, `overlay` (drawn over each other) or `relative` (like stack, with negative values below zero).
- `orientation`: `v` or `h`, inferred from the column types when omitted. Horizontal bars follow plotly's convention: `x` is the value axis and `y` the category axis.
- `histfunc`: how rows that share a category (and color) are combined: `sum` (default), `avg`, `min` or `max`.
- `text_auto`: write each bar's value on the bar.
- `color`: a column to draw one bar per value within each category, or one CSS color.

`generate_pie_plot`:

- `hole`: 0 for a pie, up to 0.95 for a donut.
- `pull`: how far every slice is separated from the centre, as a fraction of the radius.
- `textinfo`: `label`, `percent`, `value`, any `+` combination of them, or `none`; `textposition`: `inside`, `outside`, `auto` or `none`.
- `sort`: largest slice first (the default) or CSV order.
- `color`: a column that groups slices by color (defaults to `names`, so each slice gets its own), or one CSS color.

`generate_contour_plot`:

- `x`, `y` and `z` numeric columns: the (x, y) points are pivoted into a grid and `z` is drawn as bands or lines.
- Omit `z` to get a 2d density contour of the x/y points instead, which needs no value column.
- `kind`: `filled` (colored bands, the default) or `lines` (contour lines with level labels).
- `levels`: how many contour levels to draw; `colorscale`: the colormap.

`generate_heatmap_plot`:

- Long format: `x` and `y` category columns and the numeric `z` column; repeated (x, y) pairs are averaged into one cell.
- `colorscale`: the colormap; `text_auto`: write each cell's value in the cell.
- Use `generate_imshow_plot` when the data is already a matrix instead of long rows.

`generate_imshow_plot`:

- The CSV is already a matrix: the first column holds the row labels and every other column is numeric. Rows are drawn from the top, in file order, so a correlation matrix keeps its diagonal.
- `aspect`: `auto` (cells stretch to fill) or `equal` (square cells, for images).
- `colorscale` and `text_auto` as for the heatmap; the PNG gets a colorbar like the HTML.

`generate_ternary_plot`:

- `a`, `b`, `c` are three non-negative parts of a whole; each row is normalized by its sum.
- The `a` corner is at the top, `b` at the bottom-left and `c` at the bottom-right, matching plotly.
- `kind`: `scatter` (default) or `line` to join the rows in file order; `markers` adds dots to a line.
- `color`: a column, or one CSS color; `size` (scatter only) and `size_max` scale the points; `hovername` feeds the tooltip.

`generate_log_plot`:

- `kind`: `line` (default) or `scatter`. Both axes are logarithmic by default; set `log_x` or `log_y` to `false` for a semilog plot.
- The values on a log axis must be positive; non-positive values are rejected instead of silently dropped.
- `color`, `markers` and `hovername` as for the line and scatter tools.

`generate_error_bar_plot`: Scatter, line or vertical bar charts with symmetric or asymmetric x/y errors from numeric columns. Select `kind` and supply `error_x` and/or `error_y`; asymmetric errors also use the corresponding `_minus` column.

`generate_box_plot`: Compare distributions by category and color, vertically or horizontally. Choose which points to show (`all`, `outliers`, `suspectedoutliers`, or `none`).

`generate_histogram_plot`: Bin a numeric column, optionally by color, with count, sum, average, minimum or maximum aggregation. Supports normalization, cumulative counts or sums, horizontal orientation and grouped, stacked, overlay or relative bars.

`generate_distplot`: Show a histogram with a KDE or normal curve and optional rug, with optional color groups and normalization.

`generate_2d_histogram_plot`: Bin two numeric columns into a colored grid, counting rows or aggregating a numeric `z` column, with optional normalization and color scale.

The HTML and the optional PNG are built from the same request. matplotlib has native step styles for `hv`/`vh`/`hvh` and the `vhv` staircase is drawn by hand. Splines use scipy (a straight segment below four points) and pass through the remaining points when y has gaps, where plotly breaks the curve. Bars are aggregated in pandas with `histfunc` before both outputs, so the two files show the same numbers; `stack` and `relative` put positives above zero and negatives below, as plotly does. Pies draw the labels outside and the value/percent text inside; plotly's `auto` position picks per slice instead. Heatmaps pivot in pandas once, so both files share the grid. Density contours smooth a 2d histogram with scipy (plotly uses a kernel density estimate), which gives the same shape. The ternary triangle and its grid are drawn by hand because matplotlib has no ternary projection.

PNG export uses matplotlib (Agg backend, no browser needed, so it works inside the Linux sandbox). The interactive HTML is rendered by plotly. Trendlines use statsmodels (or numpy for OLS), and splines use scipy's `make_interp_spline`.

The chart tools share [`output.py`](./src/charts_mcp/output.py): the `dataset`/`out`/`title` arguments every tool takes (`ChartArgs`), the `png` switch, the `out.html`/`out.png` convention and the `html_path`/`image_path` result (`save`), the column checks and their error messages (`require_columns`, `require_numeric`), the plotly palette and one-series-per-color-value grouping, the `color` column-or-CSS-color rule, which rows can be drawn, text-x positions and bar widths, and the matplotlib frame (title, axes, grid, tick thinning, save and close). The point tools (`scatter`, `bubble`, `ternary`, `log`) also share [`points.py`](./src/charts_mcp/tools/points.py), which scales marker areas and draws a categorical, continuous or single-color point cloud, and the grid tools (`contour`, `heatmap`, `imshow`) share [`grids.py`](./src/charts_mcp/tools/grids.py), which pivots long rows into a matrix, resolves colormap names for both libraries, thins tick labels and draws the cells, colorbar and values. A new chart tool only decides which shape to draw into the axes it is given, so the headless-PNG rationale and the file layout live in one place.

## Desktop capability

[`vulcanus-mcp.json`](./vulcanus-mcp.json) registers the server as the `charts` capability ("Chart generation") for the Vulcanus desktop. During development the desktop launches it with `uv run --no-sync --project <this directory> charts-mcp`, so run `uv sync --project apps/charts-mcp` after changing dependencies. Capabilities are discovered automatically from `apps/*/vulcanus-mcp.json`; enabled capabilities are enabled by default and apply to the next agent turn.

For an external MCP client, configure a stdio server:

```json
{
  "mcpServers": {
    "charts": {
      "command": "uv",
      "args": ["run", "--project", "/absolute/path/to/vulcanus/apps/charts-mcp", "charts-mcp"]
    }
  }
}
```

The server initially exposes `search_tools` and `call_tool`. Search for something like "generate a line chart", then call `call_tool` with `{"name": "charts__generate_line_plot", "arguments": {...}}`.

See the [guide for adding an MCP server](../../docs/adding-an-mcp-server.md) for the full checklist.

## Develop

```sh
uv sync
uv run pytest
```

The tests run every tool against a small CSV and check that the HTML is always written and the PNG only on request, that a wrong column name is answered with the names that exist, and the cases where the PNG once disagreed with the HTML.
