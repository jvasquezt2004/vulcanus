import os
import runpy
import sys
from pathlib import Path

from mcp_toolkit import run_cli, run_server

from .lazy import lazy

_SRC = Path(__file__).parent

# Built lazily: `charts list` and `charts --help` must not import pandas/plotly/scipy/statsmodels. The real tool is
# imported on the first access to its args schema or on the first call.
TOOLS = [
    lazy("charts_mcp.tools.scatter_plot", "GenerateScatterPlot", _SRC / "tools/scatter_plot.py"),
    lazy("charts_mcp.tools.bubble_plot", "GenerateBubblePlot", _SRC / "tools/bubble_plot.py"),
    lazy("charts_mcp.tools.line_plot", "GenerateLinePlot", _SRC / "tools/line_plot.py"),
    lazy("charts_mcp.tools.bar_plot", "GenerateBarPlot", _SRC / "tools/bar_plot.py"),
    lazy("charts_mcp.tools.pie_plot", "GeneratePiePlot", _SRC / "tools/pie_plot.py"),
    lazy("charts_mcp.tools.contour_plot", "GenerateContourPlot", _SRC / "tools/contour_plot.py"),
    lazy("charts_mcp.tools.heatmap_plot", "GenerateHeatmapPlot", _SRC / "tools/heatmap_plot.py"),
    lazy("charts_mcp.tools.imshow_plot", "GenerateImshowPlot", _SRC / "tools/imshow_plot.py"),
    lazy("charts_mcp.tools.ternary_plot", "GenerateTernaryPlot", _SRC / "tools/ternary_plot.py"),
    lazy("charts_mcp.tools.log_plot", "GenerateLogPlot", _SRC / "tools/log_plot.py"),
    lazy("charts_mcp.tools.error_bar_plot", "GenerateErrorBarPlot", _SRC / "tools/error_bar_plot.py"),
    lazy("charts_mcp.tools.box_plot", "GenerateBoxPlot", _SRC / "tools/box_plot.py"),
    lazy("charts_mcp.tools.histogram_plot", "GenerateHistogramPlot", _SRC / "tools/histogram_plot.py"),
    lazy("charts_mcp.tools.distplot", "GenerateDistplot", _SRC / "tools/distplot.py"),
    lazy("charts_mcp.tools.hist2d_plot", "GenerateHist2dPlot", _SRC / "tools/hist2d_plot.py"),
]


def run_script(argv: list[str]) -> int:
    """`charts run script.py [arguments]`: for the chart no tool draws. The script runs with what the tools are built
    on (plotly, matplotlib, pandas, scipy, statsmodels), which the agent's own Python does not have."""
    if not argv or argv[0] in ("-h", "--help"):
        print("usage: charts run script.py [arguments]\n\nRun a Python script with plotly, matplotlib, pandas, scipy and statsmodels available. "
              "Write the chart with fig.write_html(path); matplotlib draws without a display.", file=sys.stderr)
        return 0 if argv else 2
    os.environ.setdefault("MPLBACKEND", "Agg")  # headless, as the tools draw
    sys.argv = argv
    runpy.run_path(argv[0], run_name="__main__")
    return 0


COMMANDS = {"run": ("Run a Python script of your own with plotly, matplotlib, pandas and scipy available: for charts no tool draws", run_script)}


def cli_main(argv: list[str] | None = None) -> None:
    """The desktop and shell entry point; no arguments prints help instead of serving MCP."""
    raise SystemExit(run_cli("charts", TOOLS, sys.argv[1:] if argv is None else argv, COMMANDS))


def main(argv: list[str] | None = None) -> None:
    run_server(
        name="charts",
        tools=TOOLS,
        argv=argv,
        commands=COMMANDS,
        instructions=(
            "Tools for generating charts from datasets. You can make 2d and 3d scatter plots and bubble charts, line charts "
            "(line, spline, step, area and stacked area), bar charts (grouped, stacked, overlay, relative, vertical and horizontal), "
            "pie or donut charts, contour plots (filled, lines or point density), heatmaps and imshow images of matrices, ternary "
            "plots, log-axis line/scatter charts, error-bar scatter/line/bar charts, box plots, histograms, distribution plots "
            "and 2d histograms, from a CSV file."
        ),
    )

if __name__ == "__main__":
    main()
