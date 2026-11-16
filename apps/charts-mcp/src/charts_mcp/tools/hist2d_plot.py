from functools import partial
from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd
import plotly.express as px
from mcp_toolkit import Tool
from pydantic import Field

from ..output import ChartArgs, ChartResult, SAVES, plotted_rows, png, require_numeric, save
from .grids import colormap
from .hists import AGGREGATIONS, HistNorm, bin_edges, bin_index, plotly_histnorm, value_label

HistFunc = Literal["count", "sum", "avg", "min", "max"]


class GenerateHist2dPlotArgs(ChartArgs):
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


class GenerateHist2dPlot(Tool[GenerateHist2dPlotArgs, ChartResult]):
    name = "generate_2d_histogram_plot"
    description = (
        "Generate a 2d histogram from a CSV dataset, to see where many overlapping points concentrate: the x/y plane is split into a grid of bins and each cell is colored by how "
        "many rows fall in it, or by an aggregation of the z column (histfunc sum, avg, min or max)."
        + SAVES
    )

    def run(self, args: GenerateHist2dPlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        self._validate(df, args)

        edges_x, edges_y, grid = self._grid(df, args)
        label = value_label(args.histfunc, args.z, args.histnorm)
        cmap, scale = colormap(args.colorscale)

        return save(args, self._figure(df, args, edges_x, edges_y, scale, label),
                    partial(self._draw, edges_x, edges_y, grid, args, cmap, label))

    # ------------------------------------------------------------------ request checks

    @staticmethod
    def _validate(df: pd.DataFrame, args: GenerateHist2dPlotArgs) -> None:
        for column in filter(None, (args.x, args.y, args.z)):
            require_numeric(df, column, "bin it")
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
        cells = frame.groupby(["_ybin", "_xbin"])[args.z].agg(AGGREGATIONS[args.histfunc])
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
