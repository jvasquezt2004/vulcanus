from pathlib import Path

import pandas as pd
import plotly.express as px
from mcp_toolkit import Tool
from pydantic import BaseModel, Field

from ..output import ChartResult, outputs, plotted_rows, png, resolve_color
from .points import draw_points, marker_sizes


class GenerateBubblePlotArgs(BaseModel):
    dataset: Path = Field(description="Path to the CSV dataset the chart is built from.")
    out: Path = Field(description="Path where the chart files are saved, without file extension, e.g. /tmp/sales_bubbles.")
    x: str = Field(description="Name of the column to use for the x axis.")
    y: str = Field(description="Name of the column to use for the y axis.")
    size: str = Field(description="Name of the numeric column that sets each bubble's area. This is what makes it a bubble chart.")
    z: str | None = Field(None, description="Name of the column to use for the z axis. Add it to render 3d bubbles.")
    color: str | None = Field(None, description="Either the name of a column to color bubbles by (a category or a numeric scale), or a CSS color (e.g. 'red', '#ff8800') applied to every bubble.")
    size_max: float = Field(20, gt=0, le=500, description="Width, in pixels, of the largest bubble; every other one scales down from it.")
    hovername: str | None = Field(None, description="Name of the column whose value appears at the top of every tooltip box when hovering. Optional, only used in the HTML output.")
    title: str = Field(description="Title of the chart.")


class GenerateBubblePlot(Tool[GenerateBubblePlotArgs, ChartResult]):
    name = "generate_bubble_plot"
    description = (
        "Generate a bubble chart from a CSV dataset: a scatter plot whose marker size is a numeric column. If the data is not a CSV yet, "
        "save it to one first (e.g. with pandas), then pass its path. Add the z column for 3d bubbles; color can be a column (category "
        "or numeric scale) or one CSS color. Saves both a PNG image and an HTML file."
    )

    def run(self, args: GenerateBubblePlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)

        for column in (args.x, args.y, args.z, args.size, args.hovername):
            if column is not None and column not in df.columns:
                raise ValueError(f"Column '{column}' is not in the dataset. Available columns: {', '.join(df.columns)}")

        if not pd.api.types.is_numeric_dtype(df[args.size]):
            raise ValueError(f"Column '{args.size}' must be numeric to size the bubbles; got dtype '{df[args.size].dtype}'")

        color_column, literal_color = resolve_color(df, args.color)

        common = {
            "x": args.x,
            "y": args.y,
            "size": args.size,
            "size_max": args.size_max,
            "color": color_column,
            "hover_name": args.hovername,
            "title": args.title,
        }
        fig = px.scatter_3d(df, z=args.z, **common) if args.z else px.scatter(df, **common)
        if literal_color:
            fig.update_traces(marker={"color": literal_color})

        png_file, html_file = outputs(args.out)
        fig.write_html(str(html_file))
        self._draw(df, args, color_column, literal_color, png_file)

        return ChartResult(image_path=png_file, html_path=html_file)

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame, the axes, the file and the marker drawing are shared.

    def _draw(self, df: pd.DataFrame, args: GenerateBubblePlotArgs,
              color_column: str | None, literal_color: str | None, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        sub = plotted_rows(df, args.x, args.y, args.z, args.size, color_column)
        sub = sub.assign(_size=marker_sizes(sub[args.size], args.size_max))

        layout = {"size": (10, 8), "projection": "3d"} if args.z else {}
        with png(png_file, args.title, args.x, args.y, **layout) as ax:
            draw_points(ax, sub, args.x, args.y, args.z, color_column, literal_color)
            if args.z:
                ax.set_zlabel(args.z)
