from functools import partial
from pathlib import Path

import pandas as pd
import plotly.express as px
from mcp_toolkit import Tool
from pydantic import Field

from ..output import ChartArgs, ChartResult, SAVES, plotted_rows, png, require_columns, require_numeric, save
from .grids import colormap, draw_matrix, matrix


class GenerateHeatmapPlotArgs(ChartArgs):
    x: str = Field(description="Name of the column for the horizontal axis; each value becomes a column of the grid.")
    y: str = Field(description="Name of the column for the vertical axis; each value becomes a row of the grid.")
    z: str = Field(description="Name of the numeric column with the value of each cell. Repeated (x, y) pairs are averaged.")
    colorscale: str = Field("Viridis", description="Colormap name, e.g. 'viridis', 'magma', 'Blues' or 'RdBu'.")
    text_auto: bool = Field(False, description="Write each cell's value in the cell.")


class GenerateHeatmapPlot(Tool[GenerateHeatmapPlotArgs, ChartResult]):
    name = "generate_heatmap_plot"
    description = (
        "Generate a heatmap from a CSV dataset in long format, to compare a value across two categories by color: pass the x and y category columns and the numeric z column, and "
        "the (x, y) pairs are pivoted into a grid of colored cells. Use generate_imshow_plot instead when the data is already a "
        "matrix."
        + SAVES
    )

    def run(self, args: GenerateHeatmapPlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        require_columns(df, args.x, args.y)
        require_numeric(df, args.z, "color the cells")

        sub = plotted_rows(df, args.x, args.y, args.z)
        wide = matrix(sub, args.x, args.y, args.z, sort=False)
        _, scale = colormap(args.colorscale)

        return save(args, self._figure(wide, args, scale), partial(self._draw, wide, args))

    # ------------------------------------------------------------------ interactive HTML

    @staticmethod
    def _figure(wide: pd.DataFrame, args: GenerateHeatmapPlotArgs, scale: str):
        fig = px.imshow(
            wide.to_numpy(dtype=float),
            x=[str(column) for column in wide.columns],
            y=[str(index) for index in wide.index],
            origin="lower", aspect="auto",
            color_continuous_scale=scale,
            text_auto=args.text_auto,
            title=args.title,
        )
        fig.update_layout(coloraxis_colorbar_title_text=args.z)
        fig.update_xaxes(title_text=args.x)
        fig.update_yaxes(title_text=args.y)
        return fig

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame and the file are output.py's.

    @staticmethod
    def _draw(wide: pd.DataFrame, args: GenerateHeatmapPlotArgs, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        cmap, _ = colormap(args.colorscale)
        with png(png_file, args.title, args.x, args.y) as ax:
            draw_matrix(ax, wide, cmap, aspect="auto", text_auto=args.text_auto, label=args.z)
