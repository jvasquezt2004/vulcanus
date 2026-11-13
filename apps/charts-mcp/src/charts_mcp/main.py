from mcp_toolkit import run_server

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


def main() -> None:
    run_server(
        name="charts",
        tools=[GenerateScatterPlot(), GenerateBubblePlot(), GenerateLinePlot(),
               GenerateBarPlot(), GeneratePiePlot(), GenerateContourPlot(),
               GenerateHeatmapPlot(), GenerateImshowPlot(), GenerateTernaryPlot(),
               GenerateLogPlot(), GenerateErrorBarPlot(), GenerateBoxPlot(),
               GenerateHistogramPlot(), GenerateDistplot(), GenerateHist2dPlot()],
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
