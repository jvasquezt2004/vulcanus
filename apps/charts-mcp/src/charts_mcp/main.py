from mcp_toolkit import run_server

from .tools.bar_plot import GenerateBarPlot
from .tools.bubble_plot import GenerateBubblePlot
from .tools.line_plot import GenerateLinePlot
from .tools.pie_plot import GeneratePiePlot
from .tools.scatter_plot import GenerateScatterPlot


def main() -> None:
    run_server(
        name="charts",
        tools=[GenerateScatterPlot(), GenerateBubblePlot(), GenerateLinePlot(),
               GenerateBarPlot(), GeneratePiePlot()],
        instructions=(
            "Tools for generating charts from datasets. You can make 2d and 3d scatter plots and bubble charts, line charts "
            "(line, spline, step, area and stacked area), bar charts (grouped, stacked, overlay, relative, vertical and horizontal) "
            "and pie or donut charts, from a CSV file."
        ),
    )

if __name__ == "__main__":
    main()
