from functools import partial
from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd
import plotly.express as px
from mcp_toolkit import Tool
from pydantic import Field

from ..output import (ChartArgs, ChartResult, SAVES, color_groups, plotted_rows, png, require_columns, require_numeric,
                      resolve_color, save, series_color)
from .points import draw_points, marker_sizes

# height of the equilateral triangle with a unit base
_HEIGHT = np.sqrt(3) / 2
_GRID = (0.2, 0.4, 0.6, 0.8)


class GenerateTernaryPlotArgs(ChartArgs):
    a: str = Field(description="Name of the numeric column for the top component.")
    b: str = Field(description="Name of the numeric column for the bottom-left component.")
    c: str = Field(description="Name of the numeric column for the bottom-right component.")
    kind: Literal["scatter", "line"] = Field(
        "scatter",
        description="'scatter' for points, or 'line' to join the rows in file order.",
    )
    color: str | None = Field(
        None,
        description="Either the name of a column to color by (a category, or a numeric scale that gets a colorbar), or a CSS "
        "color applied to every point.",
    )
    size: str | None = Field(
        None, description="Name of a numeric column that sets each point's area, for kind='scatter'. Optional."
    )
    size_max: float = Field(20, gt=0, le=500, description="Only used with size: width, in pixels, of the largest point.")
    markers: bool = Field(False, description="With kind='line', also draw a dot at every row.")
    hovername: str | None = Field(
        None, description="Name of the column whose value appears at the top of every tooltip box. Optional, only used in the HTML output."
    )


class GenerateTernaryPlot(Tool[GenerateTernaryPlotArgs, ChartResult]):
    name = "generate_ternary_plot"
    description = (
        "Generate a ternary plot from three numeric columns that are parts of a whole (a, b and c, the fractions are "
        "normalized by their sum). Points go at the top (a), bottom-left (b) and bottom-right (c) corners. Supports scatter "
        "or line, color and point size."
        + SAVES
    )

    def run(self, args: GenerateTernaryPlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        color_column, literal_color = self._validate(df, args)

        return save(args, self._figure(df, args, color_column, literal_color),
                    partial(self._draw, df, args, color_column, literal_color))

    # ------------------------------------------------------------------ request checks

    @staticmethod
    def _validate(df: pd.DataFrame, args: GenerateTernaryPlotArgs) -> tuple[str | None, str | None]:
        require_columns(df, args.hovername)
        for column in (args.a, args.b, args.c):
            require_numeric(df, column, "place it on a ternary axis")
        parts = df[[args.a, args.b, args.c]].dropna()
        if (parts < 0).any().any():
            raise ValueError(f"Columns '{args.a}', '{args.b}' and '{args.c}' must be non-negative")
        if (parts.sum(axis=1) <= 0).any():
            raise ValueError(f"Some rows have '{args.a}' + '{args.b}' + '{args.c}' = 0, so they have no position on the triangle")

        if args.size is not None:
            require_numeric(df, args.size, "size the points")
            if args.kind != "scatter":
                raise ValueError("size only applies to kind='scatter'; use markers or a color column for a line chart")

        return resolve_color(df, args.color)

    # ------------------------------------------------------------------ interactive HTML

    @staticmethod
    def _figure(df: pd.DataFrame, args: GenerateTernaryPlotArgs,
                color_column: str | None, literal_color: str | None):
        common = {
            "a": args.a,
            "b": args.b,
            "c": args.c,
            "color": color_column,
            "hover_name": args.hovername,
            "title": args.title,
        }
        if args.kind == "line":
            fig = px.line_ternary(df, markers=args.markers, **common)
        else:
            fig = px.scatter_ternary(df, size=args.size, size_max=args.size_max, **common)

        if literal_color:
            fig.update_traces(marker={"color": literal_color}, line={"color": literal_color})
        return fig

    # ------------------------------------------------------------------ the PNG twin
    # plotly has no matplotlib ternary projection, so the triangle and the grid are drawn by hand.

    def _draw(self, df: pd.DataFrame, args: GenerateTernaryPlotArgs,
              color_column: str | None, literal_color: str | None, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        sub = plotted_rows(df, args.a, args.b, args.c, args.size, color_column)
        total = sub[[args.a, args.b, args.c]].sum(axis=1).to_numpy(dtype=float)
        sub = sub.assign(
            _x=(0.5 * sub[args.a] + sub[args.c]).to_numpy(dtype=float) / total,
            _y=(_HEIGHT * sub[args.a]).to_numpy(dtype=float) / total,
        )

        with png(png_file, args.title, "", "") as ax:
            self._triangle(ax, args)
            if args.kind == "line":
                self._lines(ax, sub, args, color_column, literal_color)
            else:
                sub = sub.assign(_size=marker_sizes(sub[args.size], args.size_max) if args.size else 45)
                draw_points(ax, sub, "_x", "_y", None, color_column, literal_color)
            ax.set_aspect("equal")
            ax.set_axis_off()

    @staticmethod
    def _triangle(ax, args: GenerateTernaryPlotArgs) -> None:
        """The outline, the three constant-fraction grid families and the corner labels."""
        ax.plot([0, 1, 0.5, 0], [0, 0, _HEIGHT, 0], color="#444444", linewidth=1.2, zorder=1)
        for fraction in _GRID:
            # a = fraction: horizontal, from the left side to the right side
            ax.plot([0.5 * fraction, 1 - 0.5 * fraction], [_HEIGHT * fraction, _HEIGHT * fraction],
                    color="#999999", linewidth=0.6, alpha=0.5, zorder=0)
            # b = fraction: from the bottom edge up the left side
            ax.plot([1 - fraction, 0.5 * (1 - fraction)], [0, _HEIGHT * (1 - fraction)],
                    color="#999999", linewidth=0.6, alpha=0.5, zorder=0)
            # c = fraction: from the bottom edge up the right side
            ax.plot([fraction, 0.5 + 0.5 * fraction], [0, _HEIGHT * (1 - fraction)],
                    color="#999999", linewidth=0.6, alpha=0.5, zorder=0)

        ax.text(0.5, _HEIGHT + 0.04, args.a, ha="center", va="bottom", fontsize=10)
        ax.text(-0.03, -0.04, args.b, ha="right", va="top", fontsize=10)
        ax.text(1.03, -0.04, args.c, ha="left", va="top", fontsize=10)
        ax.set_xlim(-0.14, 1.14)
        ax.set_ylim(-0.14, _HEIGHT + 0.14)

    @staticmethod
    def _lines(ax, sub: pd.DataFrame, args: GenerateTernaryPlotArgs,
               color_column: str | None, literal_color: str | None) -> None:
        for i, (label, frame) in enumerate(color_groups(sub, color_column)):
            ax.plot(frame["_x"], frame["_y"], color=series_color(i, literal_color),
                    linewidth=1.8, marker="o" if args.markers else None, markersize=4,
                    label=label or None, zorder=2)
        if color_column:
            ax.legend(title=color_column)
