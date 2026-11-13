from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd
import plotly.express as px
from mcp_toolkit import Tool
from pydantic import BaseModel, Field

from ..output import ChartResult, outputs, plotted_rows, png
from .grids import colormap
from .hists import bin_edges, bin_index, plotly_histnorm, value_label

HistFunc = Literal["count", "sum", "avg", "min", "max"]
HistNorm = Literal["count", "percent", "probability", "density", "probability density"]

_AGG = {"sum": "sum", "avg": "mean", "min": "min", "max": "max"}


class GenerateHist2dPlotArgs(BaseModel):
    dataset: Path = Field(description="Path to the CSV dataset the chart is built from.")
    out: Path = Field(description="Path where the chart files are saved, without file extension, e.g. /tmp/density_grid.")
    x: str = Field(description="Name of the numeric column for the horizontal axis.")
    y: str = Field(description="Name of the numeric column for the vertical axis.")
    z: str | None = Field(
        None,
        description="Numeric column aggregated inside each (x, y) cell when histfunc is not 'count'. Optional and unused for "
        "counting rows.",
    )
    histfunc: HistFunc = Field(
        "count",
        description="How rows in a cell are combined: 'count' counts them, while 'sum', 'avg', 'min' and 'max' aggregate the z column.",
    )
    histnorm: HistNorm = Field(
        "count",
        description="What the cell colors mean: 'count', 'percent', 'probability', 'density' or 'probability density'.",
    )
    nbinsx: int = Field(10, ge=1, le=200, description="How many bins along the x axis.")
    nbinsy: int = Field(10, ge=1, le=200, description="How many bins along the y axis.")
    colorscale: str = Field("Viridis", description="Colormap name, e.g. 'viridis', 'magma', 'Blues' or 'RdBu'.")
    text_auto: bool = Field(False, description="Write each cell's value in the cell.")
    title: str = Field(description="Title of the chart.")


class GenerateHist2dPlot(Tool[GenerateHist2dPlotArgs, ChartResult]):
    name = "generate_2d_histogram_plot"
    description = (
        "Generate a 2d histogram from a CSV dataset: the x/y plane is split into a grid of bins and each cell is colored by how "
        "many rows fall in it, or by an aggregation of the z column (histfunc sum, avg, min or max). Saves both a PNG image and "
        "an HTML file."
    )

    def run(self, args: GenerateHist2dPlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        self._validate(df, args)

        edges_x, edges_y, grid = self._grid(df, args)
        label = value_label(args.histfunc, args.z, args.histnorm)
        cmap, scale = colormap(args.colorscale)

        png_file, html_file = outputs(args.out)
        self._figure(df, args, edges_x, edges_y, scale, label).write_html(str(html_file))
        self._draw(edges_x, edges_y, grid, args, cmap, label, png_file)

        return ChartResult(image_path=png_file, html_path=html_file)

    # ------------------------------------------------------------------ request checks

    @staticmethod
    def _validate(df: pd.DataFrame, args: GenerateHist2dPlotArgs) -> None:
        for column in (args.x, args.y, args.z):
            if column is None:
                continue
            if column not in df.columns:
                raise ValueError(f"Column '{column}' is not in the dataset. Available columns: {', '.join(df.columns)}")
            if not pd.api.types.is_numeric_dtype(df[column]):
                raise ValueError(f"Column '{column}' must be numeric to bin it; got dtype '{df[column].dtype}'")
        if args.histfunc == "count" and args.z is not None:
            raise ValueError("z is only used when histfunc is sum, avg, min or max; drop it to count rows")
        if args.histfunc != "count" and args.z is None:
            raise ValueError(f"histfunc='{args.histfunc}' aggregates the z column, so pass z as well")
        if args.histfunc != "count" and args.histnorm != "count":
            raise ValueError("histnorm only applies when histfunc='count'; keep the cells as counts for an aggregation")

    # ------------------------------------------------------------------ the numbers
    # Both files are drawn from this grid, so they never disagree.

    @staticmethod
    def _grid(df: pd.DataFrame, args: GenerateHist2dPlotArgs) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        sub = plotted_rows(df, args.x, args.y, args.z)
        edges_x = bin_edges(sub[args.x], args.nbinsx)
        edges_y = bin_edges(sub[args.y], args.nbinsy)

        if args.histfunc == "count":
            # histogram2d returns (x, y); transpose so rows are y bins, which is what pcolormesh and the figure use
            grid = np.histogram2d(sub[args.x], sub[args.y], bins=[edges_x, edges_y])[0].T
            if args.histnorm != "count":
                count = len(sub)
                cell = float(edges_x[1] - edges_x[0]) * float(edges_y[1] - edges_y[0])
                factor = {"percent": 100.0 / count, "probability": 1.0 / count,
                          "density": 1.0 / cell, "probability density": 1.0 / (count * cell)}[args.histnorm]
                grid = grid * factor
            return edges_x, edges_y, grid

        frame = sub.assign(_xbin=bin_index(sub[args.x], edges_x), _ybin=bin_index(sub[args.y], edges_y))
        cells = frame.groupby(["_ybin", "_xbin"])[args.z].agg(_AGG[args.histfunc])
        grid = cells.unstack().reindex(index=range(args.nbinsy), columns=range(args.nbinsx))
        return edges_x, edges_y, grid.to_numpy(dtype=float)

    # ------------------------------------------------------------------ interactive HTML

    @staticmethod
    def _figure(df: pd.DataFrame, args: GenerateHist2dPlotArgs, edges_x: np.ndarray, edges_y: np.ndarray,
                scale: str, label: str):
        fig = px.density_heatmap(
            df,
            x=args.x,
            y=args.y,
            z=args.z,
            histfunc=args.histfunc,
            histnorm=plotly_histnorm(args.histnorm),
            nbinsx=args.nbinsx,
            nbinsy=args.nbinsy,
            text_auto=args.text_auto,
            color_continuous_scale=scale,
            title=args.title,
        )
        # the same bin edges the PNG uses, so both files agree on where the cells sit
        fig.update_traces(
            xbins={"start": float(edges_x[0]), "end": float(edges_x[-1]), "size": float(edges_x[1] - edges_x[0])},
            ybins={"start": float(edges_y[0]), "end": float(edges_y[-1]), "size": float(edges_y[1] - edges_y[0])},
        )
        fig.update_layout(coloraxis_colorbar_title_text=label)
        return fig

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame and the file are output.py's.

    @staticmethod
    def _draw(edges_x: np.ndarray, edges_y: np.ndarray, grid: np.ndarray, args: GenerateHist2dPlotArgs,
              cmap, label: str, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        with png(png_file, args.title, args.x, args.y) as ax:
            mesh = ax.pcolormesh(edges_x, edges_y, grid, cmap=cmap)
            ax.set_xlim(edges_x[0], edges_x[-1])
            ax.set_ylim(edges_y[0], edges_y[-1])
            ax.get_figure().colorbar(mesh, ax=ax, label=label)

            if args.text_auto:
                centers_x = (edges_x[:-1] + edges_x[1:]) / 2
                centers_y = (edges_y[:-1] + edges_y[1:]) / 2
                for row in range(grid.shape[0]):
                    for column in range(grid.shape[1]):
                        if np.isfinite(grid[row, column]):
                            ax.text(centers_x[column], centers_y[row], f"{grid[row, column]:g}",
                                    ha="center", va="center", fontsize=6, color="black",
                                    bbox={"facecolor": "white", "alpha": 0.6, "pad": 0.5, "edgecolor": "none"})
