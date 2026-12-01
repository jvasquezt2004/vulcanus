---
name: chart-selection
description: Choose and generate charts with the Vulcanus charts capability. Use when selecting a visualization, interpreting chart types, or creating charts from data.
---

# Chart selection

Identify the question, units, data shape and intended audience. Honor an explicitly requested chart; explain a material mismatch and suggest an alternative. Use the chart catalog below to choose a suitable type and subtype.

## Generate the chart

Use the `charts` CLI through the shell. In Vulcanus, use the exact invocation prefix for `charts` in the app's CLI capability note; it can be an absolute `uv run --no-sync --project ... charts` command rather than a bare command on PATH. Run `charts list`, then `charts <command> --help` for the chosen chart's parameters and defaults. For example:

```sh
charts generate_bar_plot --dataset sales.csv --out output/sales --x month --y revenue --title "Monthly revenue"
```

Commands read CSV files and return one JSON result on stdout with the interactive HTML path. Errors and progress go to stderr; exit codes are 0 for success, 1 for execution failure and 2 for invalid arguments. Add `--png` when you need to inspect an image or the user wants one. Check that the output files exist in the working folder; the desktop renders self-contained HTML on its board. Batch independent charts in a shell loop.

For charts the commands cannot express (facets, multiple panels, a second y axis), write a Vega-Lite spec (JSON) in the working folder and run `charts render --spec <spec.json>`. Local `data.url` files are inlined automatically; remote/external URLs are rejected. If the Python fallback (`apps/charts-mcp`) is the active CLI, use `charts run script.py [arguments]` instead: this environment includes Plotly, pandas, scipy, statsmodels and matplotlib — save self-contained HTML with `fig.write_html(path, include_plotlyjs=True)`; the board blocks network requests and external scripts. If the CLI is unavailable or disabled, report that and use an available alternative when appropriate.

Label axes, units, groups, aggregation and any normalization. Identify missing values, sampling limitations, transformations, and uncertainty when relevant. Use accessible colors and avoid implying causation from association. Explain consequential choices such as bins, smoothing or aggregation. Preserve the user's data; avoid inventing observations or error intervals.

**Port notes (`vulcanus-charts`, the Bun port):** 3D scatter/bubble (`z`) is not rendered and is rejected with a fallback message pointing at the Python `charts` CLI. The distplot's KDE/LOWESS curve is approximated with a normal curve (fallback: KDE/LOWESS via the Python CLI). Trendline is linear ('ols') only. Ternary plots use barycentric projection (approximate). If a request needs any of these, say so and use the Python fallback instead.

## Chart catalog

- **Scatter** (`generate_scatter_plot`): Relationships, clusters and outliers in paired observations. Use 3D only when a third numeric dimension is essential; depth and overlap can obscure points. Color can distinguish groups or encode a numeric value. Trendlines summarize association, not causation; inspect outliers and model assumptions.
- **Bubble** (`generate_bubble_plot`): Scatter with a numeric magnitude encoded by marker area, optionally 3D. Use for relationships with a third magnitude; overlapping bubbles and area comparisons reduce precision. Sizes must be nonnegative.
- **Line** (`generate_line_plot`): Trends across ordered time or another ordered variable. Sort rows first: points are connected in file order. Straight lines suit continuous change; spline implies interpolation and can overshoot; step suits values changing at discrete boundaries. Area emphasizes magnitude against zero; stacked area shows total and contribution over time but makes middle series difficult to compare. Use stacking only for additive quantities.
- **Bar** (`generate_bar_plot`): Compare values across categories, preferably with a zero baseline. Grouped bars compare series within categories; stacked bars show additive totals and parts; relative separates positive and negative contributions; overlay can obscure bars. Horizontal bars help long labels. Repeated categories are aggregated; choose sum, average, min or max to match the question and disclose it.
- **Pie / donut** (`generate_pie_plot`): A few nonnegative, mutually exclusive parts of one meaningful whole. Labels or a bar chart help when slices are similar or numerous; avoid using it to compare unrelated totals.
- **Error bars** (`generate_error_bar_plot`): Show supplied uncertainty or variation around scatter, line or bar values. Scatter and line allow x and/or y errors; vertical bars use y errors. Symmetric and asymmetric distances are supported. State whether errors are standard deviation, standard error, confidence interval or another quantity and how they were calculated; they are not interchangeable.
- **Box** (`generate_box_plot`): Compare median, quartiles, spread and potential outliers across groups, vertically or horizontally. Show individual points where useful, especially for small samples. Whisker and outlier conventions matter; boxes can hide multimodality and sample size. Outliers are not automatically errors.
- **Histogram** (`generate_histogram_plot`): Show the distribution of a numeric variable by binning. Count, sum, average, min and max are available; use a bar chart for categorical counts. Bin widths and boundaries affect apparent shape. Use common bins and appropriate normalization when comparing groups of different sizes; cumulative counts or sums answer running-total questions.
- **Distribution plot** (`generate_distplot`): Combine a histogram with a KDE or normal curve and optionally a rug; compare groups with color. KDE bandwidth and bins influence shape; a fitted normal curve is a model, not evidence of normality. Rug marks can become crowded. Label the normalization and interpret density as area, not probability at a point.
- **2D histogram** (`generate_2d_histogram_plot`): Bin paired numeric observations to reveal concentration when scatter points overlap. Cells show counts or an aggregation of a numeric z variable. Bin sizes, aggregation and normalization change interpretation; distinguish density of observations from the value of an aggregated variable.
- **Contour** (`generate_contour_plot`): Show levels of a numeric surface over two numeric coordinates using filled bands or lines. Supply z for a gridded surface; omit z for point density. Contours imply continuity and depend on grid and smoothing; sparse or irregular observations can mislead. Density and measured z answer different questions.
- **Heatmap** (`generate_heatmap_plot`): Compare values across two categorical dimensions using color. Input is long-form x/y/z; repeated pairs are averaged. Use an ordered sequential scale for magnitude or a diverging scale centered on a meaningful reference. Missing cells are not zero; many cells can make labels unreadable.
- **Imshow** (`generate_imshow_plot`): Display data already in matrix form, with first CSV column as row labels and remaining columns numeric. Use equal aspect for square image cells or auto for a stretched matrix. This tool displays numeric matrices, not arbitrary RGB image files. Choose a scale that makes differences interpretable.
- **Ternary** (`generate_ternary_plot`): Compare compositions of three nonnegative components of a whole. Rows are normalized by their sum, so absolute totals are lost; use scatter for samples or lines only for ordered trajectories. Explain component labels and zero-sum exclusions.
- **Log plot** (`generate_log_plot`): Line or scatter on logarithmic x, y or both axes for positive values spanning orders of magnitude or multiplicative relationships. Semilog uses one log axis; log-log uses both. Equal distances represent equal ratios, not equal differences; zero and negative values cannot be plotted on a log axis. Sort line data first.

For local implementation details and the differences between the HTML and the optional PNG, consult the charts capability's README if available. In particular density contour smoothing and spline gap behavior can differ between outputs. Check the resulting files and report their paths, chart choice and important assumptions.

## Sources

- [Plotly chart catalog](https://plotly.com/python/) covers the supported chart families and examples.
- [NIST scatter plot guide](https://www.itl.nist.gov/div898/handbook/eda/section3/eda33q.htm) discusses relationships and causality; [NIST box plot guide](https://www.itl.nist.gov/div898/handbook/eda/section3/boxplot.htm) explains quartiles and group comparisons.
- [Plotly heatmaps](https://plotly.com/python/heatmaps/) distinguishes matrix heatmaps from binned density heatmaps; [imshow](https://plotly.com/python/imshow/) explains matrix display and aspect.
- [Plotly figure structure](https://plotly.com/python/figure-structure/) describes the trace families underlying these charts.
