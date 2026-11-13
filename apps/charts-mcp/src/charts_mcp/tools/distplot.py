from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
from mcp_toolkit import Tool
from pydantic import BaseModel, Field
from scipy.stats import gaussian_kde, norm

from ..output import COLORS, ChartResult, outputs, plotted_rows, png, resolve_color
from .hists import bin_edges, curve_factor, draw_bars, height_factor, plotly_histnorm

HistNorm = Literal["count", "percent", "probability", "density", "probability density"]
Curve = Literal["kde", "normal", "none"]


class GenerateDistplotArgs(BaseModel):
    dataset: Path = Field(description="Path to the CSV dataset the chart is built from.")
    out: Path = Field(description="Path where the chart files are saved, without file extension, e.g. /tmp/scores_distplot.")
    x: str = Field(description="Name of the numeric column whose distribution is shown.")
    color: str | None = Field(
        None,
        description="Either the name of a column that draws one histogram and curve per value, or a CSS color applied to the "
        "single series.",
    )
    bins: int = Field(20, ge=1, le=200, description="How many histogram bins to split the values into.")
    histnorm: HistNorm = Field(
        "probability density",
        description="What the bar heights mean: 'count', 'percent', 'probability', 'density' or 'probability density'. "
        "The curve is scaled to sit on the bars.",
    )
    curve: Curve = Field(
        "kde",
        description="The smooth curve drawn over the bars: 'kde' (a kernel density estimate from the data), 'normal' (a "
        "normal curve with the data's mean and standard deviation) or 'none'.",
    )
    rug: bool = Field(False, description="Draw a small tick at the baseline for every observation.")
    title: str = Field(description="Title of the chart.")


class GenerateDistplot(Tool[GenerateDistplotArgs, ChartResult]):
    name = "generate_distplot"
    description = (
        "Generate a distribution plot from a CSV dataset: a histogram of one numeric column with a smooth density curve "
        "over it and an optional rug of the individual observations. Use `color` to compare groups. Saves both a PNG image "
        "and an HTML file."
    )

    def run(self, args: GenerateDistplotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        color_column, literal_color = self._validate(df, args)
        sub = plotted_rows(df, args.x, color_column)
        edges = bin_edges(sub[args.x], args.bins)

        png_file, html_file = outputs(args.out)
        self._figure(sub, args, edges, color_column, literal_color).write_html(str(html_file))
        self._draw(sub, args, edges, color_column, literal_color, png_file)

        return ChartResult(image_path=png_file, html_path=html_file)

    # ------------------------------------------------------------------ request checks

    @staticmethod
    def _validate(df: pd.DataFrame, args: GenerateDistplotArgs) -> tuple[str | None, str | None]:
        if args.x not in df.columns:
            raise ValueError(f"Column '{args.x}' is not in the dataset. Available columns: {', '.join(df.columns)}")
        if not pd.api.types.is_numeric_dtype(df[args.x]):
            raise ValueError(f"Column '{args.x}' must be numeric to show its distribution; got dtype '{df[args.x].dtype}'")
        return resolve_color(df, args.color)

    # ------------------------------------------------------------------ the curve

    @staticmethod
    def _curve(values: np.ndarray, kind: Curve) -> tuple[np.ndarray, np.ndarray] | None:
        """The grid and the probability density of the smooth curve, or None when it cannot be drawn."""
        if kind == "none" or len(values) < 2 or np.ptp(values) == 0:
            return None
        padding = 0.05 * np.ptp(values)
        grid = np.linspace(values.min() - padding, values.max() + padding, 200)
        if kind == "normal":
            return grid, norm.pdf(grid, values.mean(), values.std(ddof=1))
        return grid, gaussian_kde(values)(grid)

    # ------------------------------------------------------------------ interactive HTML

    def _figure(self, sub: pd.DataFrame, args: GenerateDistplotArgs, edges: np.ndarray,
                color_column: str | None, literal_color: str | None):
        groups = [("", sub)] if not color_column else list(sub.groupby(color_column, sort=False))
        width = float(edges[1] - edges[0])
        histnorm = plotly_histnorm(args.histnorm)
        fig = go.Figure()

        for i, (label, frame) in enumerate(groups):
            values = frame[args.x].to_numpy(dtype=float)
            color = literal_color or COLORS[i % len(COLORS)]
            fig.add_trace(go.Histogram(
                x=values,
                name=str(label) or args.x,
                marker_color=color,
                opacity=0.6,
                histnorm=histnorm,
                xbins={"start": edges[0], "end": edges[-1], "size": width},
                showlegend=bool(color_column),
            ))

            curve = self._curve(values, args.curve)
            if curve is not None:
                grid, density = curve
                fig.add_trace(go.Scatter(
                    x=grid, y=density * curve_factor(len(values), width, args.histnorm),
                    mode="lines", line={"color": color, "width": 2}, showlegend=False, hoverinfo="skip",
                ))
            if args.rug:
                fig.add_trace(go.Scatter(
                    x=values, y=np.zeros(len(values)), mode="markers",
                    marker={"symbol": "line-ns-open", "size": 8, "color": color},
                    showlegend=False, hoverinfo="skip",
                ))

        fig.update_layout(barmode="overlay", title=args.title)
        fig.update_xaxes(title_text=args.x)
        fig.update_yaxes(title_text=args.histnorm)
        return fig

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame and the file are output.py's.

    def _draw(self, sub: pd.DataFrame, args: GenerateDistplotArgs, edges: np.ndarray,
              color_column: str | None, literal_color: str | None, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        groups = [("", sub)] if not color_column else list(sub.groupby(color_column, sort=False))
        width = float(edges[1] - edges[0])
        series = []

        for i, (label, frame) in enumerate(groups):
            values = frame[args.x].to_numpy(dtype=float)
            counts = np.histogram(values, bins=edges)[0].astype(float)
            color = literal_color or COLORS[i % len(COLORS)]
            series.append((str(label) or None, counts * height_factor(len(values), width, args.histnorm), color))

        with png(png_file, args.title, args.x, args.histnorm) as ax:
            draw_bars(ax, edges, series, mode="overlay", alpha=0.55)

            for i, (label, frame) in enumerate(groups):
                values = frame[args.x].to_numpy(dtype=float)
                color = literal_color or COLORS[i % len(COLORS)]
                curve = self._curve(values, args.curve)
                if curve is not None:
                    grid, density = curve
                    ax.plot(grid, density * curve_factor(len(values), width, args.histnorm), color=color, linewidth=2)
                if args.rug:
                    ax.plot(values, np.zeros(len(values)), "|", color=color, markersize=9, markeredgewidth=1.2)

            if color_column:
                ax.legend(title=color_column)
