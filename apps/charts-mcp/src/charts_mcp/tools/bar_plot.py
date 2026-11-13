from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd
import plotly.express as px
from mcp_toolkit import Tool
from pydantic import BaseModel, Field

from ..output import COLORS, ChartResult, outputs, plotted_rows, png, resolve_color, x_values

BarMode = Literal["group", "stack", "overlay", "relative"]
Orientation = Literal["v", "h"]
HistFunc = Literal["sum", "avg", "min", "max"]

# our histfunc names -> pandas aggregation names
_AGG = {"sum": "sum", "avg": "mean", "min": "min", "max": "max"}


class GenerateBarPlotArgs(BaseModel):
    dataset: Path = Field(description="Path to the CSV dataset the chart is built from.")
    out: Path = Field(description="Path where the chart files are saved, without file extension, e.g. /tmp/sales_bars.")
    x: str = Field(description="Name of the column for the x axis: the category axis of vertical bars, or the value axis of horizontal ones.")
    y: str = Field(description="Name of the numeric column for the bar length (the y axis, unless the chart is horizontal).")
    color: str | None = Field(None, description="Either the name of a column that draws one bar per value within each category, or a CSS color (e.g. 'red', '#ff8800') applied to every bar.")
    barmode: BarMode = Field(
        "group",
        description="How the colored series share a category: 'group' side by side, 'stack' on top of each other, 'overlay' drawn over "
        "each other, or 'relative' like stack but negative values go below zero.",
    )
    orientation: Orientation | None = Field(
        None,
        description="'v' for vertical bars, 'h' for horizontal ones. Omit to infer it from the column types (a numeric x with a text y "
        "gives horizontal bars).",
    )
    histfunc: HistFunc = Field(
        "sum",
        description="How rows that share a category (and color) are combined before drawing: 'sum', 'avg', 'min' or 'max'.",
    )
    text_auto: bool = Field(False, description="Write each bar's value on the bar.")
    title: str = Field(description="Title of the chart.")


class GenerateBarPlot(Tool[GenerateBarPlotArgs, ChartResult]):
    name = "generate_bar_plot"
    description = (
        "Generate a bar chart from a CSV dataset. Pick how colored series share a category with `barmode` (group, stack, overlay or "
        "relative), and flip the bars with `orientation` ('v' or 'h', inferred when omitted). Rows with the same category are combined "
        "with `histfunc` (sum by default). Saves both a PNG image and an HTML file."
    )

    def run(self, args: GenerateBarPlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        color_column, literal_color = self._validate(df, args)

        # aggregate ourselves so the HTML and the PNG are drawn from the same numbers
        bars = self._aggregate(df, args, color_column)

        png_file, html_file = outputs(args.out)
        self._figure(bars, args, color_column, literal_color).write_html(str(html_file))
        self._draw(bars, args, color_column, literal_color, png_file)

        return ChartResult(image_path=png_file, html_path=html_file)

    @staticmethod
    def _vertical(df: pd.DataFrame, args: GenerateBarPlotArgs) -> bool:
        if args.orientation is not None:
            return args.orientation == "v"
        # plotly draws horizontal bars when the x column is numeric and the y column is not
        return not (pd.api.types.is_numeric_dtype(df[args.x]) and not pd.api.types.is_numeric_dtype(df[args.y]))

    def _columns(self, df: pd.DataFrame, args: GenerateBarPlotArgs) -> tuple[str, str]:
        """The (category, value) columns for the orientation in play."""
        return (args.x, args.y) if self._vertical(df, args) else (args.y, args.x)

    def _validate(self, df: pd.DataFrame, args: GenerateBarPlotArgs) -> tuple[str | None, str | None]:
        category, value = self._columns(df, args)
        if not pd.api.types.is_numeric_dtype(df[value]):
            raise ValueError(f"Column '{value}' must be numeric to set the bar length; got dtype '{df[value].dtype}'")
        color_column, literal_color = resolve_color(df, args.color)
        if color_column == category:
            raise ValueError(
                f"color='{color_column}' repeats the category column; drop color, since the bars are already one per category"
            )
        return color_column, literal_color

    def _aggregate(self, df: pd.DataFrame, args: GenerateBarPlotArgs, color_column: str | None) -> pd.DataFrame:
        category, value = self._columns(df, args)
        sub = plotted_rows(df, category, value, color_column)
        keys = [category] + ([color_column] if color_column else [])
        return sub.groupby(keys, sort=False)[value].agg(_AGG[args.histfunc]).reset_index()

    # ------------------------------------------------------------------ interactive HTML

    def _figure(self, bars: pd.DataFrame, args: GenerateBarPlotArgs,
                color_column: str | None, literal_color: str | None):
        common = {
            "x": args.x,
            "y": args.y,
            "color": color_column,
            "barmode": args.barmode,
            "text_auto": args.text_auto,
            "title": args.title,
        }
        if args.orientation is not None:
            common["orientation"] = args.orientation

        fig = px.bar(bars, **common)
        if literal_color:
            fig.update_traces(marker_color=literal_color)
        return fig

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame, the axes and the file are output.py's.

    def _draw(self, bars: pd.DataFrame, args: GenerateBarPlotArgs,
              color_column: str | None, literal_color: str | None, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        vertical = self._vertical(bars, args)
        category, value = (args.x, args.y) if vertical else (args.y, args.x)

        positions, labels = x_values(bars[category])
        bars = bars.assign(**{category: positions})
        if color_column:
            wide = bars.pivot_table(index=category, columns=color_column, values=value, aggfunc="first", sort=False)
        else:
            wide = bars.groupby(category, sort=False)[value].first().to_frame("")

        columns = [str(column) for column in wide.columns]
        colors = [literal_color or COLORS[i % len(COLORS)] for i in range(wide.shape[1])]

        with png(png_file, args.title, args.x, args.y, category_labels=labels if vertical else None) as ax:
            containers = self._bars(ax, wide, columns, colors, args.barmode, horizontal=not vertical)
            if not vertical:
                ax.set_yticks(wide.index.to_numpy())
                ax.set_yticklabels([str(column) for column in wide.index])
            if args.text_auto:
                for container in containers:
                    ax.bar_label(container, fmt=_number, label_type="edge", fontsize=8, padding=2)
            if color_column:
                ax.legend(title=color_column)

    @staticmethod
    def _bars(ax, wide: pd.DataFrame, columns: list[str], colors: list[str], barmode: BarMode,
              *, horizontal: bool) -> list:
        positions = wide.index.to_numpy(dtype=float)
        lengths = [wide[column].fillna(0).to_numpy(dtype=float) for column in wide.columns]
        count = len(columns)
        containers = []

        def bar(pos, length, *, offset=None, thickness=0.8, **kwargs):
            if horizontal:
                return ax.barh(pos, length, left=offset, height=thickness, **kwargs)
            return ax.bar(pos, length, bottom=offset, width=thickness, **kwargs)

        match barmode:
            case "group":
                thickness = 0.8 / count
                for i, (length, color) in enumerate(zip(lengths, colors)):
                    containers.append(bar(positions + (i - (count - 1) / 2) * thickness, length,
                                          thickness=thickness, color=color, label=columns[i]))
            case "overlay":
                for i, (length, color) in enumerate(zip(lengths, colors)):
                    containers.append(bar(positions, length, color=color, alpha=0.6, label=columns[i]))
            case _:  # stack and relative: positives above zero, negatives below
                positive_bottom = np.zeros(len(positions))
                negative_bottom = np.zeros(len(positions))
                for i, (length, color) in enumerate(zip(lengths, colors)):
                    positive = np.clip(length, 0, None)
                    negative = np.clip(length, None, 0)
                    containers.append(bar(positions, positive, offset=positive_bottom, color=color, label=columns[i]))
                    containers.append(bar(positions, negative, offset=negative_bottom, color=color))
                    positive_bottom = positive_bottom + positive
                    negative_bottom = negative_bottom + negative
        return containers


def _number(value: float) -> str:
    """A compact bar label: 1234 becomes 1.234k, 12.5 stays 12.5."""
    return f"{value / 1000:g}k" if abs(value) >= 1000 else f"{value:g}"
