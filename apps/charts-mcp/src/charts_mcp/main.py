from mcp_toolkit import run_server

from .tools.line_plot import GenerateLinePlot
from .tools.scatter_plot import GenerateScatterPlot


def main() -> None:
    run_server(
        name="charts",
        tools=[GenerateScatterPlot(), GenerateLinePlot()],
        instructions=(
            "Tools for generating charts from datasets. You can make 2d and 3d scatter plots, and line charts "
            "(line, spline, step, area and stacked area), from a CSV file."
        ),
    )

if __name__ == "__main__":
    main()
