import os
import runpy
import sys

from mcp_toolkit import run_cli, run_server

from .tools.bar_plot import GenerateBarPlot
from .tools.box_plot import GenerateBoxPlot
from .tools.bubble_plot import GenerateBubblePlot
from .tools.contour_plot import GenerateContourPlot
from .tools.distplot import GenerateDistplot
from .tools.error_bar_plot import GenerateErrorBarPlot
from .tools.heatmap_plot import GenerateHeatmapPlot
from .tools.hist2d_plot import GenerateHist2dPlot
from .tools.histogram_plot import GenerateHistogramPlot
from .tools.imshow_plot import GenerateImshowPlot
from .tools.line_plot import GenerateLinePlot
from .tools.log_plot import GenerateLogPlot
from .tools.pie_plot import GeneratePiePlot
from .tools.scatter_plot import GenerateScatterPlot
from .tools.ternary_plot import GenerateTernaryPlot


TOOLS = [GenerateScatterPlot(), GenerateBubblePlot(), GenerateLinePlot(),
         GenerateBarPlot(), GeneratePiePlot(), GenerateContourPlot(),
         GenerateHeatmapPlot(), GenerateImshowPlot(), GenerateTernaryPlot(),
         GenerateLogPlot(), GenerateErrorBarPlot(), GenerateBoxPlot(),
         GenerateHistogramPlot(), GenerateDistplot(), GenerateHist2dPlot()]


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
