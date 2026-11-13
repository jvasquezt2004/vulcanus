from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd
import plotly.graph_objects as go
from mcp_toolkit import Tool
from pydantic import BaseModel, Field

from ..output import COLORS, ChartResult, outputs, plotted_rows, png, resolve_color, x_values

Kind = Literal["scatter", "line", "bar"]


class GenerateErrorBarPlotArgs(BaseModel):
    dataset: Path = Field(description="Path to the CSV dataset the chart is built from.")
    out: Path = Field(description="Path where the chart files are saved, without file extension, e.g. /tmp/measurements.")
    x: str = Field(description="Name of the column for the x axis (numeric or a category).")
    y: str = Field(description="Name of the numeric column for the y axis, the value the error bars surround.")
    kind: Kind = Field(
        "scatter",
        description="'scatter' for independent points, 'line' to join the rows in file order, or 'bar' for one bar per row.",
    )
    error_x: str | None = Field(None, description="Numeric column with the x error (the plus side when it is asymmetric).")
    error_x_minus: str | None = Field(None, description="Numeric column with the x error on the minus side, making it asymmetric.")
    error_y: str | None = Field(None, description="Numeric column with the y error (the plus side when it is asymmetric).")
    error_y_minus: str | None = Field(None, description="Numeric column with the y error on the minus side, making it asymmetric.")
    color: str | None = Field(
        None,
        description="Either the name of a column that draws one series per value, or a CSS color applied to all of them.",
    )
    title: str = Field(description="Title of the chart.")


class GenerateErrorBarPlot(Tool[GenerateErrorBarPlotArgs, ChartResult]):
    name = "generate_error_bar_plot"
    description = (
        "Generate a scatter, line or bar chart with error bars from a CSV dataset. Pass the columns holding the errors as "
        "`error_x`/`error_y`, plus `error_x_minus`/`error_y_minus` for asymmetric bars. Rows become one point, line vertex or "
        "bar each. Saves both a PNG image and an HTML file."
    )

    def run(self, args: GenerateErrorBarPlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        color_column, literal_color = self._validate(df, args)
        sub = plotted_rows(df, args.x, args.y, args.error_x, args.error_x_minus, args.error_y, args.error_y_minus,
                           color_column)

        png_file, html_file = outputs(args.out)
        self._figure(sub, args, color_column, literal_color).write_html(str(html_file))
        self._draw(sub, args, color_column, literal_color, png_file)

        return ChartResult(image_path=png_file, html_path=html_file)

    # ------------------------------------------------------------------ request checks

    @staticmethod
    def _validate(df: pd.DataFrame, args: GenerateErrorBarPlotArgs) -> tuple[str | None, str | None]:
        for column in (args.x, args.y):
            if column not in df.columns:
                raise ValueError(f"Column '{column}' is not in the dataset. Available columns: {', '.join(df.columns)}")
        if not pd.api.types.is_numeric_dtype(df[args.y]):
            raise ValueError(f"Column '{args.y}' must be numeric to put error bars on it; got dtype '{df[args.y].dtype}'")

        for plus, minus, axis in ((args.error_x, args.error_x_minus, "x"), (args.error_y, args.error_y_minus, "y")):
            if minus is not None and plus is None:
                raise ValueError(f"error_{axis}_minus needs error_{axis} as well: pass the plus side too")
            for column in (plus, minus):
                if column is None:
                    continue
                if column not in df.columns:
                    raise ValueError(f"Column '{column}' is not in the dataset. Available columns: {', '.join(df.columns)}")
                if not pd.api.types.is_numeric_dtype(df[column]):
                    raise ValueError(f"Column '{column}' must be numeric to set the error bars; got dtype '{df[column].dtype}'")
                if (df[column] < 0).any():
                    raise ValueError(f"Column '{column}' has negative errors; error bars take non-negative distances")

        if args.error_x is None and args.error_y is None:
            raise ValueError("Pass at least one of error_x or error_y; without errors use the scatter, line or bar tool")
        if args.kind == "bar" and args.error_x is not None:
            raise ValueError("kind='bar' draws vertical bars, so their errors go in error_y; use kind='scatter' for error_x")

        color_column, literal_color = resolve_color(df, args.color)
        if args.kind == "bar":
            keys = [args.x] + ([color_column] if color_column else [])
            if df.dropna(subset=[args.x]).duplicated(subset=keys).any():
                raise ValueError(
                    f"Column '{args.x}' repeats within a color series, so rows share a bar: plotly would stack them and "
                    "their error bars would not line up. Aggregate the rows first (one row per bar) or use "
                    "generate_bar_plot to show the summary."
                )
        return color_column, literal_color

    # ------------------------------------------------------------------ shared helpers

    @staticmethod
    def _error(sub: pd.DataFrame, plus: str | None, minus: str | None):
        """The plotly error spec for one axis, or None when the request has no error there."""
        if plus is None:
            return None
        spec = {"type": "data", "array": sub[plus].to_numpy(dtype=float), "thickness": 1.5, "width": 4}
        if minus is not None:
            spec.update({"symmetric": False, "arrayminus": sub[minus].to_numpy(dtype=float)})
        return spec

    @staticmethod
    def _matplotlib_error(sub: pd.DataFrame, plus: str | None, minus: str | None):
        """matplotlib wants [minus, plus] rows for asymmetric errors."""
        if plus is None:
            return None
        upper = sub[plus].to_numpy(dtype=float)
        if minus is None:
            return upper
        return np.vstack([sub[minus].to_numpy(dtype=float), upper])

    # ------------------------------------------------------------------ interactive HTML

    def _figure(self, sub: pd.DataFrame, args: GenerateErrorBarPlotArgs,
                color_column: str | None, literal_color: str | None):
        groups = [("", sub)] if not color_column else list(sub.groupby(color_column, sort=False))
        fig = go.Figure()

        for i, (label, frame) in enumerate(groups):
            color = literal_color or COLORS[i % len(COLORS)]
            common = {
                "x": frame[args.x],
                "y": frame[args.y],
                "name": str(label) or args.y,
                "showlegend": bool(color_column),
                "error_x": self._error(frame, args.error_x, args.error_x_minus),
                "error_y": self._error(frame, args.error_y, args.error_y_minus),
            }
            if args.kind == "bar":
                fig.add_trace(go.Bar(marker_color=color, **common))
            else:
                mode = "lines+markers" if args.kind == "line" else "markers"
                fig.add_trace(go.Scatter(mode=mode, line={"color": color, "width": 2},
                                         marker={"color": color, "size": 8}, **common))

        fig.update_layout(title=args.title, barmode="group", hovermode="closest")
        fig.update_xaxes(title_text=args.x)
        fig.update_yaxes(title_text=args.y)
        return fig

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame and the file are output.py's.

    def _draw(self, sub: pd.DataFrame, args: GenerateErrorBarPlotArgs,
              color_column: str | None, literal_color: str | None, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        positions, labels = x_values(sub[args.x])
        sub = sub.assign(_pos=positions)
        groups = [("", sub)] if not color_column else list(sub.groupby(color_column, sort=False))

        with png(png_file, args.title, args.x, args.y, category_labels=labels) as ax:
            width = self._bar_width(positions, labels)
            each = width / max(len(groups), 1) if color_column else width
            for i, (label, frame) in enumerate(groups):
                color = literal_color or COLORS[i % len(COLORS)]
                offset = (i - (len(groups) - 1) / 2) * each if color_column and args.kind == "bar" else 0.0
                xerr = self._matplotlib_error(frame, args.error_x, args.error_x_minus)
                yerr = self._matplotlib_error(frame, args.error_y, args.error_y_minus)

                if args.kind == "bar":
                    ax.bar(frame["_pos"] + offset, frame[args.y], width=each, color=color, yerr=yerr,
                           capsize=3, ecolor=color, label=str(label) or None)
                else:
                    ax.errorbar(frame["_pos"] + offset, frame[args.y], xerr=xerr, yerr=yerr,
                                fmt="-o" if args.kind == "line" else "o", color=color, ecolor=color,
                                capsize=3, linewidth=2, markersize=5, label=str(label) or None)
            if color_column:
                ax.legend(title=color_column)

    @staticmethod
    def _bar_width(positions: np.ndarray, labels: list[str] | None) -> float:
        """A bar thickness that leaves a gap between the categories (or between evenly spaced numbers)."""
        if labels is not None:
            return 0.8
        unique = np.unique(positions)
        gaps = np.diff(unique)
        return 0.8 * float(gaps.min()) if len(gaps) else 0.8
