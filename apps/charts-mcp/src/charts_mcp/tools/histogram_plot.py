from functools import partial
from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd
import plotly.express as px
from mcp_toolkit import Tool
from pydantic import Field

from ..output import (ChartArgs, ChartResult, SAVES, color_groups, compact_number, plotted_rows, png, require_numeric,
                      resolve_color, save, series_color)
from .hists import AGGREGATIONS, HistNorm, bin_edges, bin_index, draw_bars, height_factor, plotly_histnorm, value_label

HistFunc = Literal["count", "sum", "avg", "min", "max"]
BarMode = Literal["group", "stack", "overlay", "relative"]


class GenerateHistogramPlotArgs(ChartArgs):
    x: str = Field(description="Name of the numeric column whose distribution the bars show.")
    y: str | None = Field(
        None,
        description="Numeric column to aggregate inside each bin when histfunc is not 'count' (e.g. the sales of each order). "
        "Optional and unused for counting rows.",
    )
    color: str | None = Field(
        None,
        description="Either the name of a column that draws one histogram per value, or a CSS color applied to every bar.",
    )
    histfunc: HistFunc = Field(
        "count",
        description="How rows in a bin are combined: 'count' counts them, while 'sum', 'avg', 'min' and 'max' aggregate the y column.",
    )
    histnorm: HistNorm = Field(
        "count",
        description="What the bar heights mean: 'count', 'percent', 'probability', 'density' or 'probability density'.",
    )
    nbins: int = Field(20, ge=1, le=200, description="How many bins to split the x values into.")
    barmode: BarMode = Field(
        "group",
        description="How colored histograms share the plot: 'group' side by side, 'overlay' translucent, 'stack' on top of each "
        "other, or 'relative' like stack.",
    )
    orientation: Literal["v", "h"] = Field("v", description="'v' for vertical bars, 'h' for horizontal ones.")
    cumulative: bool = Field(False, description="Add each bin to the ones before it instead of drawing it on its own.")
    text_auto: bool = Field(False, description="Write each bar's value on the bar.")


class GenerateHistogramPlot(Tool[GenerateHistogramPlotArgs, ChartResult]):
    name = "generate_histogram_plot"
    description = (
        "Generate a histogram from a CSV dataset: how often each range of values occurs, with one numeric column's distribution split into `nbins` bins, colored per "
        "group, normalized (count, percent, probability, density) and optionally cumulative. Bars can aggregate the y column "
        "with `histfunc` instead of counting rows."
        + SAVES
    )

    def run(self, args: GenerateHistogramPlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        color_column, literal_color = self._validate(df, args)

        series, edges = self._series(df, args, color_column, literal_color)

        return save(args, self._figure(df, args, edges, color_column, literal_color),
                    partial(self._draw, series, edges, args, color_column))

    # ------------------------------------------------------------------ request checks

    @staticmethod
    def _validate(df: pd.DataFrame, args: GenerateHistogramPlotArgs) -> tuple[str | None, str | None]:
        require_numeric(df, args.x, "bin it into a histogram", hint="Use generate_bar_plot to count categories.")
        if args.histfunc != "count":
            if args.y is None:
                raise ValueError(f"histfunc='{args.histfunc}' aggregates the y column, so pass y as well")
            require_numeric(df, args.y, "aggregate it")
            if args.histnorm != "count":
                raise ValueError("histnorm only applies when histfunc='count'; keep the heights as counts for an aggregation")
        if args.cumulative and args.histfunc not in ("count", "sum"):
            raise ValueError("cumulative only applies to counts and sums; avg, min and max have no meaningful running total")
        return resolve_color(df, args.color)

    # ------------------------------------------------------------------ the numbers
    # Both files are drawn from these heights, so they never disagree.

    @staticmethod
    def _series(df: pd.DataFrame, args: GenerateHistogramPlotArgs,
                color_column: str | None, literal_color: str | None) -> tuple[list[tuple[str | None, np.ndarray, str]], np.ndarray]:
        sub = plotted_rows(df, args.x, args.y, color_column)
        edges = bin_edges(sub[args.x], args.nbins)
        sub = sub.assign(_bin=bin_index(sub[args.x], edges))
        width = float(edges[1] - edges[0])

        series = []
        for i, (label, frame) in enumerate(color_groups(sub, color_column)):
            if args.histfunc == "count":
                heights = np.bincount(frame["_bin"], minlength=args.nbins).astype(float)
                heights = heights * height_factor(len(frame), width, args.histnorm)
                if args.cumulative:
                    heights = np.cumsum(heights)
            else:
                heights = np.full(args.nbins, np.nan if args.histfunc in ("avg", "min", "max") else 0.0)
                agg = frame.groupby("_bin", sort=False)[args.y].agg(AGGREGATIONS[args.histfunc])
                heights[agg.index.to_numpy()] = agg.to_numpy(dtype=float)
                if args.cumulative:
                    heights = np.cumsum(np.nan_to_num(heights))
            series.append((label or None, heights, series_color(i, literal_color)))
        return series, edges

    # ------------------------------------------------------------------ interactive HTML

    def _figure(self, df: pd.DataFrame, args: GenerateHistogramPlotArgs, edges: np.ndarray,
                color_column: str | None, literal_color: str | None):
        # the same bin edges the PNG uses, so both files agree on where the bars sit
        bins = {"start": float(edges[0]), "end": float(edges[-1]), "size": float(edges[1] - edges[0])}
        common = {
            "color": color_column,
            "histfunc": args.histfunc,
            "histnorm": plotly_histnorm(args.histnorm),
            "nbins": args.nbins,
            "barmode": args.barmode,
            "orientation": args.orientation,
            "cumulative": args.cumulative,
            "text_auto": args.text_auto,
            "title": args.title,
        }
        if args.orientation == "v":
            fig = px.histogram(df, x=args.x, y=args.y, **common)
            fig.update_traces(xbins=bins)
        else:
            # a horizontal histogram bins the y column and counts along x
            fig = px.histogram(df, y=args.x, x=args.y, **common)
            fig.update_traces(ybins=bins)
        if literal_color:
            fig.update_traces(marker_color=literal_color)
        return fig

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame and the file are output.py's.

    @staticmethod
    def _draw(series: list[tuple[str | None, np.ndarray, str]], edges: np.ndarray, args: GenerateHistogramPlotArgs,
              color_column: str | None, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        horizontal = args.orientation == "h"
        label = value_label(args.histfunc, args.y, args.histnorm)
        x_label, y_label = (label, args.x) if horizontal else (args.x, label)

        with png(png_file, args.title, x_label, y_label) as ax:
            containers = draw_bars(ax, edges, series, mode=args.barmode, horizontal=horizontal,
                                   alpha=0.5 if args.barmode == "overlay" else 1.0)
            if args.text_auto:
                for container in containers:
                    ax.bar_label(container, fmt=compact_number, label_type="edge", fontsize=8, padding=2)
            if color_column:
                ax.legend(title=color_column)
