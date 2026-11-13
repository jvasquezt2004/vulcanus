from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd
import plotly.express as px
from matplotlib.patches import Patch
from mcp_toolkit import Tool
from pydantic import BaseModel, Field

from ..output import COLORS, ChartResult, outputs, plotted_rows, png, resolve_color

Points = Literal["all", "outliers", "suspectedoutliers", "none"]


class GenerateBoxPlotArgs(BaseModel):
    dataset: Path = Field(description="Path to the CSV dataset the chart is built from.")
    out: Path = Field(description="Path where the chart files are saved, without file extension, e.g. /tmp/salary_boxes.")
    y: str = Field(description="Name of the numeric column whose distribution each box shows.")
    x: str | None = Field(
        None,
        description="Name of a column that draws one box per value along the category axis. Optional: omit it for a single box.",
    )
    color: str | None = Field(
        None,
        description="Either the name of a column that colors (and, with x, splits) the boxes, or a CSS color applied to every box.",
    )
    orientation: Literal["v", "h"] = Field("v", description="'v' for vertical boxes, 'h' for horizontal ones.")
    points: Points = Field(
        "outliers",
        description="Which individual observations to draw: 'all', 'outliers' (the default), 'suspectedoutliers' or 'none'.",
    )
    notched: bool = Field(False, description="Draw a notch around the median, which shows the confidence interval.")
    boxmean: bool = Field(False, description="Mark the mean with a dashed line inside each box.")
    log: bool = Field(False, description="Put the value axis on a logarithmic scale; the values must be positive.")
    title: str = Field(description="Title of the chart.")


class GenerateBoxPlot(Tool[GenerateBoxPlotArgs, ChartResult]):
    name = "generate_box_plot"
    description = (
        "Generate a box plot from a CSV dataset: the five-number summary and outliers of a numeric column, optionally one box "
        "per category (x) and split or colored by a second column (color). Supports horizontal boxes, notches, mean markers "
        "and showing all points. Saves both a PNG image and an HTML file."
    )

    def run(self, args: GenerateBoxPlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        color_column, literal_color = self._validate(df, args)

        png_file, html_file = outputs(args.out)
        self._figure(df, args, color_column, literal_color).write_html(str(html_file))
        self._draw(df, args, color_column, literal_color, png_file)

        return ChartResult(image_path=png_file, html_path=html_file)

    # ------------------------------------------------------------------ request checks

    @staticmethod
    def _validate(df: pd.DataFrame, args: GenerateBoxPlotArgs) -> tuple[str | None, str | None]:
        for column in (args.y, args.x):
            if column is not None and column not in df.columns:
                raise ValueError(f"Column '{column}' is not in the dataset. Available columns: {', '.join(df.columns)}")
        if not pd.api.types.is_numeric_dtype(df[args.y]):
            raise ValueError(f"Column '{args.y}' must be numeric to summarize it with a box; got dtype '{df[args.y].dtype}'")

        color_column, literal_color = resolve_color(df, args.color)
        if args.log and (df[args.y].dropna() <= 0).any():
            raise ValueError(f"Column '{args.y}' has non-positive values, which a log value axis cannot show")
        return color_column, literal_color

    # ------------------------------------------------------------------ interactive HTML

    @staticmethod
    def _figure(df: pd.DataFrame, args: GenerateBoxPlotArgs,
                color_column: str | None, literal_color: str | None):
        common = {
            "color": color_column,
            "points": False if args.points == "none" else args.points,
            "notched": args.notched,
            "title": args.title,
        }
        if args.orientation == "v":
            fig = px.box(df, x=args.x, y=args.y, log_y=args.log, **common)
        else:
            fig = px.box(df, x=args.y, y=args.x, orientation="h", log_x=args.log, **common)

        if args.boxmean:
            fig.update_traces(boxmean=True)
        if args.points == "all":
            fig.update_traces(jitter=0.3)
        if literal_color:
            fig.update_traces(marker_color=literal_color, line_color=literal_color, fillcolor=literal_color)
        return fig

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame and the file are output.py's.

    def _draw(self, df: pd.DataFrame, args: GenerateBoxPlotArgs,
              color_column: str | None, literal_color: str | None, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        sub = plotted_rows(df, args.y, args.x, color_column)
        entries, categories, legend, width = self._boxes(sub, args, color_column, literal_color)
        vertical = args.orientation == "v"

        category_label = args.x or color_column or ""
        x_label, y_label = (category_label, args.y) if vertical else (args.y, category_label)

        with png(png_file, args.title, x_label, y_label) as ax:
            boxes = ax.boxplot(
                [values for _, values, _ in entries],
                positions=[position for position, _, _ in entries],
                widths=width, patch_artist=True, notch=args.notched,
                showmeans=args.boxmean, meanline=args.boxmean,
                meanprops={"linestyle": "--", "color": "black"},
                showfliers=args.points in ("outliers", "suspectedoutliers"),
                vert=vertical, manage_ticks=False,
            )

            colors = [color for _, _, color in entries]
            for i, (patch, color) in enumerate(zip(boxes["boxes"], colors)):
                patch.set_facecolor(color)
                patch.set_alpha(0.5)
                patch.set_edgecolor(color)
                for artist in (boxes["medians"][i], boxes["whiskers"][2 * i], boxes["whiskers"][2 * i + 1],
                               boxes["caps"][2 * i], boxes["caps"][2 * i + 1]):
                    artist.set_color(color)

            if args.points == "all":
                self._points(ax, entries, vertical, width)
            self._ticks(ax, categories, vertical)
            if legend:
                ax.legend(handles=[Patch(facecolor=color, alpha=0.5, edgecolor=color, label=label)
                                   for label, color in legend], title=color_column)

            if args.log:
                ax.set_yscale("log") if vertical else ax.set_xscale("log")

    @staticmethod
    def _boxes(sub: pd.DataFrame, args: GenerateBoxPlotArgs, color_column: str | None,
               literal_color: str | None) -> tuple[list[tuple[float, np.ndarray, str]], list[str], list[tuple[str, str]], float]:
        """(position, values, color) per box, the category ticks, the color legend and the box width."""
        def values_of(frame):
            return frame[args.y].to_numpy(dtype=float)

        if args.x is None:
            if not color_column:
                return [(0.0, values_of(sub), literal_color or COLORS[0])], [], [], 0.8
            names = list(pd.unique(sub[color_column]))
            entries = [(float(i), values_of(sub[sub[color_column] == name]), literal_color or COLORS[i % len(COLORS)])
                       for i, name in enumerate(names)]
            legend = [(str(name), literal_color or COLORS[i % len(COLORS)]) for i, name in enumerate(names)]
            return entries, [str(name) for name in names], legend, 0.8

        categories = [str(name) for name in pd.unique(sub[args.x])]
        if color_column is None or color_column == args.x:
            entries = [(float(i), values_of(sub[sub[args.x] == name]),
                        literal_color or (COLORS[0] if color_column is None else COLORS[i % len(COLORS)]))
                       for i, name in enumerate(pd.unique(sub[args.x]))]
            legend = [] if color_column is None else [(str(name), COLORS[i % len(COLORS)])
                                                      for i, name in enumerate(pd.unique(sub[args.x]))]
            return entries, categories, legend, 0.8

        shades = list(pd.unique(sub[color_column]))
        each = 0.8 / len(shades)
        entries = []
        for i, name in enumerate(pd.unique(sub[args.x])):
            row = sub[sub[args.x] == name]
            for j, shade in enumerate(shades):
                values = row[row[color_column] == shade]
                if values.empty:
                    continue
                entries.append((i + (j - (len(shades) - 1) / 2) * each, values_of(values),
                                literal_color or COLORS[j % len(COLORS)]))
        legend = [(str(shade), literal_color or COLORS[j % len(COLORS)]) for j, shade in enumerate(shades)]
        return entries, categories, legend, each

    @staticmethod
    def _points(ax, entries: list[tuple[float, np.ndarray, str]], vertical: bool, width: float) -> None:
        """Jitter every observation around its box so the raw data is visible."""
        rng = np.random.default_rng(0)
        for position, values, color in entries:
            jitter = rng.uniform(-0.15, 0.15, len(values)) * width
            if vertical:
                ax.scatter(position + jitter, values, s=9, color=color, alpha=0.45, linewidths=0, zorder=3)
            else:
                ax.scatter(values, position + jitter, s=9, color=color, alpha=0.45, linewidths=0, zorder=3)

    @staticmethod
    def _ticks(ax, categories: list[str], vertical: bool) -> None:
        """The category labels, thinned to about ten ticks; a single unlabelled box gets none."""
        if not categories:
            ax.set_xticks([]) if vertical else ax.set_yticks([])
            return
        every = max(1, len(categories) // 10)
        positions = list(range(0, len(categories), every))
        labels = categories[::every]
        if vertical:
            ax.set_xticks(positions, labels)
        else:
            ax.set_yticks(positions, labels)
