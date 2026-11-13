from pathlib import Path
from typing import Literal

import pandas as pd
import plotly.express as px
from mcp_toolkit import Tool
from pydantic import BaseModel, Field

from ..output import COLORS, ChartResult, outputs, plotted_rows, png, resolve_color
from .points import draw_points

LogKind = Literal["line", "scatter"]


class GenerateLogPlotArgs(BaseModel):
    dataset: Path = Field(description="Path to the CSV dataset the chart is built from.")
    out: Path = Field(description="Path where the chart files are saved, without file extension, e.g. /tmp/growth_log.")
    x: str = Field(description="Name of the numeric column for the x axis. A log x axis needs positive values.")
    y: str = Field(description="Name of the numeric column for the y axis. A log y axis needs positive values.")
    kind: LogKind = Field("line", description="'line' joins the rows in file order; 'scatter' draws independent points.")
    log_x: bool = Field(True, description="Put the x axis on a logarithmic scale.")
    log_y: bool = Field(True, description="Put the y axis on a logarithmic scale. Turn one off for a semilog plot.")
    color: str | None = Field(
        None,
        description="Either the name of a column that draws one line (or point group) per value, or a CSS color applied to all.",
    )
    markers: bool = Field(False, description="With kind='line', also draw a dot at every data point.")
    hovername: str | None = Field(
        None, description="Name of the column whose value appears at the top of every tooltip box. Optional, only used in the HTML output."
    )
    title: str = Field(description="Title of the chart.")


class GenerateLogPlot(Tool[GenerateLogPlotArgs, ChartResult]):
    name = "generate_log_plot"
    description = (
        "Generate a line or scatter chart on logarithmic axes from a CSV dataset. Both axes are log by default; set log_x or "
        "log_y to false for a semilog plot. The values on a log axis must be positive. Saves both a PNG image and an HTML file."
    )

    def run(self, args: GenerateLogPlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        color_column, literal_color = self._validate(df, args)

        png_file, html_file = outputs(args.out)
        self._figure(df, args, color_column, literal_color).write_html(str(html_file))
        self._draw(df, args, color_column, literal_color, png_file)

        return ChartResult(image_path=png_file, html_path=html_file)

    # ------------------------------------------------------------------ request checks

    @staticmethod
    def _validate(df: pd.DataFrame, args: GenerateLogPlotArgs) -> tuple[str | None, str | None]:
        if not (args.log_x or args.log_y):
            raise ValueError("Both axes are linear; use generate_line_plot or generate_scatter_plot instead of a log plot")

        for column in (args.x, args.y):
            if column not in df.columns:
                raise ValueError(f"Column '{column}' is not in the dataset. Available columns: {', '.join(df.columns)}")
            if not pd.api.types.is_numeric_dtype(df[column]):
                raise ValueError(f"Column '{column}' must be numeric to use a log axis; got dtype '{df[column].dtype}'")

        values = df[[args.x, args.y]].dropna()
        if args.log_x and (values[args.x] <= 0).any():
            raise ValueError(f"Column '{args.x}' has non-positive values, which a log x axis cannot show")
        if args.log_y and (values[args.y] <= 0).any():
            raise ValueError(f"Column '{args.y}' has non-positive values, which a log y axis cannot show")

        return resolve_color(df, args.color)

    # ------------------------------------------------------------------ interactive HTML

    @staticmethod
    def _figure(df: pd.DataFrame, args: GenerateLogPlotArgs,
                color_column: str | None, literal_color: str | None):
        common = {
            "x": args.x,
            "y": args.y,
            "color": color_column,
            "log_x": args.log_x,
            "log_y": args.log_y,
            "hover_name": args.hovername,
            "title": args.title,
        }
        if args.kind == "line":
            fig = px.line(df, markers=args.markers, **common)
        else:
            fig = px.scatter(df, **common)

        if literal_color:
            fig.update_traces(line_color=literal_color, marker_color=literal_color)
        return fig

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame and the file are output.py's.

    def _draw(self, df: pd.DataFrame, args: GenerateLogPlotArgs,
              color_column: str | None, literal_color: str | None, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        sub = plotted_rows(df, args.x, args.y, color_column)

        with png(png_file, args.title, args.x, args.y) as ax:
            if args.kind == "scatter":
                draw_points(ax, sub.assign(_size=45), args.x, args.y, None, color_column, literal_color)
            else:
                groups = [("", sub)] if not color_column else list(sub.groupby(color_column, sort=False))
                for i, (label, frame) in enumerate(groups):
                    ax.plot(frame[args.x], frame[args.y], color=literal_color or COLORS[i % len(COLORS)],
                            linewidth=2, marker="o" if args.markers else None, markersize=4,
                            label=str(label) or None)
                if color_column:
                    ax.legend(title=color_column)

            if args.log_x:
                ax.set_xscale("log")
            if args.log_y:
                ax.set_yscale("log")
