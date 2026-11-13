from functools import partial
from pathlib import Path
from typing import Literal

import pandas as pd
import plotly.express as px
from mcp_toolkit import Tool
from pydantic import Field

from ..output import ChartArgs, ChartResult, SAVES, png, save
from .grids import colormap, draw_matrix


class GenerateImshowPlotArgs(ChartArgs):
    dataset: Path = Field(
        description="Path to a CSV that is already a matrix: the first column holds the row labels and every other column is one "
        "numeric column of the matrix.",
    )
    colorscale: str = Field("Viridis", description="Colormap name, e.g. 'viridis', 'magma', 'Blues' or 'RdBu'.")
    aspect: Literal["auto", "equal"] = Field(
        "auto",
        description="'auto' stretches the cells to fill the plot; 'equal' keeps them square, which suits images.",
    )
    text_auto: bool = Field(False, description="Write each cell's value in the cell.")


class GenerateImshowPlot(Tool[GenerateImshowPlotArgs, ChartResult]):
    name = "generate_imshow_plot"
    description = (
        "Render a CSV that is already a matrix (first column = row labels, remaining columns = numbers) as one colored image, "
        "like a correlation matrix or a small picture. Use generate_heatmap_plot instead when the data is in long x/y/z format."
        + SAVES
    )

    def run(self, args: GenerateImshowPlotArgs) -> ChartResult:
        wide = pd.read_csv(args.dataset, index_col=0)
        if wide.empty or wide.shape[1] == 0:
            raise ValueError("The CSV has no matrix columns after the row-label column")

        bad = [str(column) for column in wide.columns if not pd.api.types.is_numeric_dtype(wide[column])]
        if bad:
            raise ValueError(
                f"Column(s) {', '.join(bad)} are not numeric; imshow needs a matrix with row labels in the first column and "
                "numbers in the rest"
            )

        wide = wide.astype(float)
        _, scale = colormap(args.colorscale)

        return save(args, self._figure(wide, args, scale), partial(self._draw, wide, args))

    # ------------------------------------------------------------------ interactive HTML

    @staticmethod
    def _figure(wide: pd.DataFrame, args: GenerateImshowPlotArgs, scale: str):
        fig = px.imshow(
            wide.to_numpy(),
            x=[str(column) for column in wide.columns],
            y=[str(index) for index in wide.index],
            aspect=args.aspect,  # rows from the top, as in the file: a correlation matrix keeps its diagonal
            color_continuous_scale=scale,
            text_auto=args.text_auto,
            title=args.title,
        )
        if wide.index.name:
            fig.update_yaxes(title_text=str(wide.index.name))
        return fig

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame and the file are output.py's.

    @staticmethod
    def _draw(wide: pd.DataFrame, args: GenerateImshowPlotArgs, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        cmap, _ = colormap(args.colorscale)
        with png(png_file, args.title, "", str(wide.index.name or "")) as ax:
            draw_matrix(ax, wide, cmap, aspect=args.aspect, origin="upper", text_auto=args.text_auto)
