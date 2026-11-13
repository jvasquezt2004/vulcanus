from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd
import plotly.express as px
from mcp_toolkit import Tool
from pydantic import BaseModel, Field
from statsmodels.nonparametric.smoothers_lowess import lowess

from ..output import COLORS, ChartResult, outputs, plotted_rows, png, resolve_color

_MAX_LEGEND_GROUPS = 20


class GenerateScatterPlotArgs(BaseModel):
    dataset: Path = Field(description="Path to the CSV dataset the chart is built from.")
    out: Path = Field(description="Path where the chart files are saved, without file extension, e.g. /tmp/sales_scatter.")
    x: str = Field(description="Name of the column to use for the x axis.")
    y: str = Field(description="Name of the column to use for the y axis.")
    z: str | None = Field(None, description="Name of the column to use for the z axis. Add it to render a 3d scatter plot.")
    color: str | None = Field(None, description="Either the name of a column to color points by, or a CSS color (e.g. 'red', '#ff8800') applied to every point.")
    size: str | None = Field(None, description="Name of the numeric column that sets the area of each point. Only add it if the column exists in the data.")
    hovername: str | None = Field(None, description="Name of the column whose value appears at the top of every tooltip box when hovering. Optional, only used in the HTML output.")
    trendline: Literal["ols", "lowess"] | None = Field(None, description="Statistical best fit line, only for 2d plots: 'ols' for a linear fit or 'lowess' for a smooth local one.")
    title: str = Field(description="Title of the chart.")


class GenerateScatterPlot(Tool[GenerateScatterPlotArgs, ChartResult]):
    name = "generate_scatter_plot"
    description = (
        "Generate a scatter plot from a CSV dataset. If the data is not a CSV yet, save it to one first (e.g. with pandas), then pass its path. "
        "Add the z axis column to get a 3d plot. Saves both a PNG image and an HTML file."
    )

    def run(self, args: GenerateScatterPlotArgs) -> ChartResult:
        if args.trendline and args.z:
            raise ValueError("trendline is only supported for 2d scatter plots; drop either z or trendline")

        df = pd.read_csv(args.dataset)

        for column in (args.x, args.y, args.z, args.size, args.hovername):
            if column is not None and column not in df.columns:
                raise ValueError(f"Column '{column}' is not in the dataset. Available columns: {', '.join(df.columns)}")

        color_column, literal_color = resolve_color(df, args.color)

        common = {
            "x": args.x,
            "y": args.y,
            "color": color_column,
            "size": args.size,
            "hover_name": args.hovername,
            "title": args.title,
        }
        if args.z:
            fig = px.scatter_3d(df, z=args.z, **common)
        else:
            fig = px.scatter(df, trendline=args.trendline, **common)

        if literal_color:
            fig.update_traces(marker={"color": literal_color})

        png_file, html_file = outputs(args.out)
        fig.write_html(str(html_file))
        self._draw(df, args, color_column, literal_color, png_file)

        return ChartResult(image_path=png_file, html_path=html_file)

    @staticmethod
    def _marker_sizes(values: pd.Series) -> np.ndarray:
        span = values.max() - values.min()
        scaled = (values - values.min()) / span if span > 0 else pd.Series(np.full(len(values), 0.5), index=values.index)
        return 25 + 275 * scaled.to_numpy() ** 0.5

    @staticmethod
    def _sizes(frame: pd.DataFrame, args: GenerateScatterPlotArgs):
        return frame["_size_scaled"] if args.size else 45

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame, the axes and the file are output.py's.

    def _draw(self, df: pd.DataFrame, args: GenerateScatterPlotArgs,
              color_column: str | None, literal_color: str | None, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        sub = plotted_rows(df, args.x, args.y, args.z, args.size, color_column)
        if args.size:
            sub = sub.assign(_size_scaled=self._marker_sizes(sub[args.size]))

        layout = {"size": (10, 8), "projection": "3d"} if args.z else {}
        with png(png_file, args.title, args.x, args.y, **layout) as ax:
            self._scatter(ax, sub, args, color_column, literal_color, z=sub[args.z] if args.z else None)
            if args.z:
                ax.set_zlabel(args.z)
            elif args.trendline:
                self._trendline(ax, sub, args, color_column)

    def _scatter(self, ax, sub: pd.DataFrame, args: GenerateScatterPlotArgs,
                 color_column: str | None, literal_color: str | None,
                 z: pd.Series | None) -> None:
        def plot(xs, ys, zs, s, **kwargs):
            if zs is not None:
                return ax.scatter(xs, ys, zs, s=s, alpha=0.75, depthshade=True, edgecolors="white", linewidths=0.4, **kwargs)
            return ax.scatter(xs, ys, s=s, alpha=0.75, edgecolors="white", linewidths=0.4, **kwargs)

        if literal_color:
            plot(sub[args.x], sub[args.y], z, self._sizes(sub, args), color=literal_color)
            return

        if color_column:
            series = sub[color_column]
            if pd.api.types.is_numeric_dtype(series) and series.nunique() > _MAX_LEGEND_GROUPS:
                sc = plot(sub[args.x], sub[args.y], z, self._sizes(sub, args), c=series, cmap="viridis")
                if z is None and sc is not None:
                    ax.get_figure().colorbar(sc, ax=ax, label=color_column)
                return
            for i, (group, frame) in enumerate(sub.groupby(color_column, sort=True)):
                plot(frame[args.x], frame[args.y], frame[args.z] if args.z else None,
                     self._sizes(frame, args), color=COLORS[i % len(COLORS)], label=str(group))
            ax.legend(title=color_column, loc="best", frameon=True)
            return

        plot(sub[args.x], sub[args.y], z, self._sizes(sub, args), color=COLORS[0])

    def _trendline(self, ax, sub: pd.DataFrame, args: GenerateScatterPlotArgs, color_column: str | None) -> None:
        groups = [(None, sub)] if not color_column else list(sub.groupby(color_column, sort=True))
        for i, (group, frame) in enumerate(groups):
            frame = frame.sort_values(args.x)
            if len(frame) < 3:
                continue
            x = frame[args.x].to_numpy(dtype=float)
            y = frame[args.y].to_numpy(dtype=float)
            color = COLORS[i % len(COLORS)] if group is not None else "#333333"
            if args.trendline == "ols":
                slope, intercept = np.polyfit(x, y, 1)
                xs = np.linspace(x.min(), x.max(), 100)
                ys = slope * xs + intercept
            else:  # lowess
                smooth = lowess(y, x, frac=2 / 3, return_sorted=True)
                xs, ys = smooth[:, 0], smooth[:, 1]
            ax.plot(xs, ys, color=color, linestyle="--", linewidth=1.8, alpha=0.9,
                    label=f"{args.trendline}: {group}" if group is not None else args.trendline)
        if color_column:
            ax.legend(loc="best", frameon=True)
