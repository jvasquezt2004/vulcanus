from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
from mcp_toolkit import Tool
from pydantic import BaseModel, Field
from scipy.ndimage import gaussian_filter

from ..output import ChartResult, outputs, plotted_rows, png
from .grids import colormap, matrix

ContourKind = Literal["filled", "lines"]


class GenerateContourPlotArgs(BaseModel):
    dataset: Path = Field(description="Path to the CSV dataset the chart is built from.")
    out: Path = Field(description="Path where the chart files are saved, without file extension, e.g. /tmp/field_contour.")
    x: str = Field(description="Name of the numeric column for the x axis.")
    y: str = Field(description="Name of the numeric column for the y axis.")
    z: str | None = Field(
        None,
        description="Name of the numeric column with the value at each (x, y) point. Omit it to draw a density contour of the "
        "x/y points instead, which needs no z.",
    )
    kind: ContourKind = Field(
        "filled",
        description="'filled' for colored contour bands, or 'lines' for contour lines with labels.",
    )
    levels: int = Field(10, ge=2, le=50, description="How many contour levels to draw.")
    colorscale: str = Field("Viridis", description="Colormap name, e.g. 'viridis', 'magma', 'Blues' or 'RdBu'.")
    title: str = Field(description="Title of the chart.")


class GenerateContourPlot(Tool[GenerateContourPlotArgs, ChartResult]):
    name = "generate_contour_plot"
    description = (
        "Generate a contour plot from a CSV dataset. With x, y and z columns the points are pivoted into a grid and z is drawn "
        "as filled bands or labeled lines; without z, the x/y points get a 2d density contour. Saves both a PNG image and an HTML file."
    )

    def run(self, args: GenerateContourPlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        self._validate(df, args)

        png_file, html_file = outputs(args.out)
        self._figure(df, args).write_html(str(html_file))
        self._draw(df, args, png_file)

        return ChartResult(image_path=png_file, html_path=html_file)

    # ------------------------------------------------------------------ request checks

    @staticmethod
    def _validate(df: pd.DataFrame, args: GenerateContourPlotArgs) -> None:
        for column in (args.x, args.y, args.z):
            if column is None:
                continue
            if column not in df.columns:
                raise ValueError(f"Column '{column}' is not in the dataset. Available columns: {', '.join(df.columns)}")
            if not pd.api.types.is_numeric_dtype(df[column]):
                raise ValueError(f"Column '{column}' must be numeric to place it on a contour grid; got dtype '{df[column].dtype}'")

    # ------------------------------------------------------------------ interactive HTML

    def _figure(self, df: pd.DataFrame, args: GenerateContourPlotArgs):
        _, scale = colormap(args.colorscale)
        coloring = "fill" if args.kind == "filled" else "lines"
        show_labels = args.kind == "lines"

        if args.z is None:
            sub = plotted_rows(df, args.x, args.y)
            fig = px.density_contour(sub, x=args.x, y=args.y, title=args.title)
            fig.update_traces(contours_coloring=coloring, contours_showlabels=show_labels,
                              ncontours=args.levels, colorscale=scale,
                              colorbar={"title": "density"})
            return fig

        wide = self._grid(df, args)
        fig = go.Figure(go.Contour(
            x=wide.columns, y=wide.index, z=wide.to_numpy(),
            colorscale=scale, ncontours=args.levels,
            contours={"coloring": coloring, "showlabels": show_labels},
            colorbar={"title": args.z},
        ))
        fig.update_layout(title=args.title)
        return fig

    def _grid(self, df: pd.DataFrame, args: GenerateContourPlotArgs) -> pd.DataFrame:
        sub = plotted_rows(df, args.x, args.y, args.z)
        wide = matrix(sub, args.x, args.y, args.z, sort=True)
        if wide.shape[0] < 2 or wide.shape[1] < 2:
            raise ValueError("A contour needs at least two distinct values in both the x and y columns")
        return wide

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame and the file are output.py's.

    def _draw(self, df: pd.DataFrame, args: GenerateContourPlotArgs, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        cmap, _ = colormap(args.colorscale)

        with png(png_file, args.title, args.x, args.y) as ax:
            if args.z is None:
                sub = plotted_rows(df, args.x, args.y)
                # plotly smooths the points into a density estimate; a smoothed 2d histogram is the same picture
                counts, xedges, yedges = np.histogram2d(sub[args.x], sub[args.y], bins=60)
                counts = gaussian_filter(counts, sigma=2)
                x = (xedges[:-1] + xedges[1:]) / 2
                y = (yedges[:-1] + yedges[1:]) / 2
                z, label = counts.T, "density"
            else:
                wide = self._grid(df, args)
                x, y, z, label = wide.columns.to_numpy(dtype=float), wide.index.to_numpy(dtype=float), wide.to_numpy(dtype=float), args.z

            if args.kind == "filled":
                mappable = ax.contourf(x, y, z, levels=args.levels, cmap=cmap)
            else:
                mappable = ax.contour(x, y, z, levels=args.levels, cmap=cmap)
                ax.clabel(mappable, inline=True, fontsize=8, fmt="%g")
            ax.get_figure().colorbar(mappable, ax=ax, label=label)
