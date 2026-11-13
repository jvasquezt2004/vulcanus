# Charts MCP

A standalone, local stdio MCP server that generates charts from datasets. It exposes two tools: `generate_scatter_plot` (2d and 3d scatter plots) and `generate_line_plot` (line, spline, step, area and stacked area charts), served through a searchable gateway (`search_tools` / `call_tool`) by the shared [mcp-toolkit](../../packages/mcp-toolkit).

## Run

From this directory, use `uv run charts-mcp`. From elsewhere, use an absolute project path:

```sh
uv run --project /absolute/path/to/apps/charts-mcp charts-mcp
```

The project resolves the shared toolkit from `../../packages/mcp-toolkit`, so retain that package in the monorepo. The server communicates over MCP stdio; an MCP client normally starts it. Keep stdout exclusively for MCP traffic.

## Tools

Both tools build from a CSV and save two files: a PNG image and an HTML file for rendering in the UI. Pass the path without an extension and both are written next to it (`out.png`, `out.html`). If the data is not a CSV yet, save it to one first (e.g. with pandas) and pass its path.

`generate_scatter_plot`:

- 2d plot by default; add the `z` column for a 3d plot.
- `color`: either the name of a column to color points by, or a CSS color (e.g. `red`, `#ff8800`) applied to every point.
- `size`: name of a numeric column that sets each point's area.
- `hovername`: name of the column shown at the top of every hover tooltip.
- `trendline`: `ols` (linear) or `lowess` (smooth), 2d only.

`generate_line_plot`:

- `kind` picks the subtype: `line` (straight segments), `spline` (smooth curve), `step` (stepped), `area` (filled to zero) or `stacked_area` (series stacked, needs `color` set to a column).
- `step_shape`: for `step`, one of `hv` (horizontal then vertical, the default), `vh`, `hvh` or `vhv` (the centred variants).
- `smoothness`: for `spline`, 0 to 1.3, applied to the HTML output.
- `color`: a column to draw one line per value, or a CSS color for a single line.
- `markers`, `dash`, `width`, `connectgaps`: points on the line, dash pattern, thickness, and bridging missing y values.
- Rows are joined in file order, matching plotly (it does not reorder either), so sort the CSV first if it is not already ordered.

The HTML and the PNG are built from the same request. matplotlib has native step styles for `hv`/`vh`/`hvh` and the `vhv` staircase is drawn by hand. Splines use scipy (a straight segment below four points) and pass through the remaining points when y has gaps, where plotly breaks the curve.

PNG export uses matplotlib (Agg backend, no browser needed, so it works inside the Linux sandbox). The interactive HTML is rendered by plotly. Trendlines use statsmodels (or numpy for OLS), and splines use scipy's `make_interp_spline`.

Both tools share [`output.py`](./src/charts_mcp/output.py): the `out.png`/`out.html` convention, the `image_path`/`html_path` result, the plotly palette, the `color` column-or-CSS-color rule, which rows can be drawn, text-x positions, and the matplotlib frame (title, axes, grid, tick thinning, save and close). A new chart tool only decides which shape to draw into the axes it is given, so the headless-PNG rationale and the file layout live in one place.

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
