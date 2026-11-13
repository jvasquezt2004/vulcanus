from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd
import plotly.express as px
from mcp_toolkit import Tool
from pydantic import BaseModel, Field
from scipy.interpolate import make_interp_spline

from ..output import COLORS, ChartResult, outputs, plotted_rows, png, resolve_color, x_values

# plotly dash names -> matplotlib line styles
_DASHES = {"solid": "-", "dot": ":", "dash": "--", "longdash": (0, (8, 3)),
           "dashdot": "-.", "longdashdot": (0, (8, 3, 2, 3))}

# plotly step shapes -> matplotlib draw styles; vhv has no equivalent and is drawn by hand
_STEPS = {"hv": "post", "vh": "pre", "hvh": "mid"}


LineKind = Literal["line", "spline", "step", "area", "stacked_area"]
StepShape = Literal["hv", "vh", "hvh", "vhv"]
Dash = Literal["solid", "dot", "dash", "longdash", "dashdot", "longdashdot"]


class GenerateLinePlotArgs(BaseModel):
    dataset: Path = Field(description="Path to the CSV dataset the chart is built from.")
    out: Path = Field(description="Path where the chart files are saved, without file extension, e.g. /tmp/sales_line.")
    x: str = Field(description="Name of the column for the x axis. Rows are joined in file order, so sort the CSV first if it is not.")
    y: str = Field(description="Name of the numeric column for the y axis.")
    color: str | None = Field(
        None,
        description="Either the name of a column that splits the data into one line per value (a category or series id), "
        "or a CSS color (e.g. 'red', '#ff8800') applied to the single line.",
    )
    kind: LineKind = Field(
        "line",
        description="Line chart subtype: 'line' for straight segments, 'spline' for a smooth curve, 'step' for a stepped "
        "line (see step_shape), 'area' for a filled line, or 'stacked_area' for series stacked on top of each other "
        "(needs color set to a column).",
    )
    step_shape: StepShape | None = Field(
        None,
        description="Only for kind='step': 'hv' (horizontal then vertical), 'vh' (vertical then horizontal), "
        "'hvh' (horizontal-vertical-horizontal, centred) or 'vhv' (vertical-horizontal-vertical, centred). Defaults to 'hv'.",
    )
    smoothness: float = Field(
        1.0,
        ge=0.0,
        le=1.3,
        description="Only for kind='spline': curve tension from 0 (nearly straight) to 1.3 (very loose). Applied to the HTML output.",
    )
    markers: bool = Field(False, description="Also draw a dot at every data point.")
    dash: Dash | None = Field(
        None,
        description="Line pattern: 'solid' (default), 'dot', 'dash', 'longdash', 'dashdot' or 'longdashdot'.",
    )
    width: float = Field(2.5, gt=0, le=20, description="Line thickness in pixels.")
    connectgaps: bool = Field(
        False,
        description="Connect the line across missing (NaN/empty) y values instead of leaving a gap.",
    )
    hovername: str | None = Field(
        None,
        description="Name of the column whose value appears at the top of every tooltip box when hovering. Optional, only used in the HTML output.",
    )
    title: str = Field(description="Title of the chart.")


class GenerateLinePlot(Tool[GenerateLinePlotArgs, ChartResult]):
    name = "generate_line_plot"
    description = (
        "Generate a line chart from a CSV dataset. Pick the subtype with `kind`: 'line' (straight segments), 'spline' (smooth), "
        "'step' (stepped; step_shape picks hv/vh/hvh/vhv), 'area' (filled to zero) or 'stacked_area' (series stacked, needs "
        "color). Also supports markers, dashes, line width and connecting gaps. Rows are joined in file order, so sort the CSV "
        "first if it is not. Saves both a PNG image and an HTML file."
    )

    def run(self, args: GenerateLinePlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        color_column, literal_color = self._validate(df, args)
        png_file, html_file = outputs(args.out)

        self._figure(df, args, color_column, literal_color).write_html(str(html_file))
        self._draw(df, args, color_column, literal_color, png_file)

        return ChartResult(image_path=png_file, html_path=html_file)

    # ------------------------------------------------------------------ request checks

    @staticmethod
    def _validate(df: pd.DataFrame, args: GenerateLinePlotArgs) -> tuple[str | None, str | None]:
        """Check what the library does not: plotly already rejects unknown columns and bad enum values
        itself, but it happily draws a text y column as a category and ignores meaningless combinations."""
        if args.y in df.columns and not pd.api.types.is_numeric_dtype(df[args.y]):
            raise ValueError(f"Column '{args.y}' must be numeric to draw a line; got dtype '{df[args.y].dtype}'")

        color_column, literal_color = resolve_color(df, args.color)

        if args.step_shape is not None and args.kind != "step":
            raise ValueError("step_shape only applies to kind='step'; drop it or switch the kind")
        if args.kind == "stacked_area" and color_column is None:
            raise ValueError(
                "kind='stacked_area' needs color set to a column name so there are several series to stack; "
                "set color, or use kind='area' for a single filled line"
            )
        return color_column, literal_color

    # ------------------------------------------------------------------ interactive HTML

    def _figure(self, df: pd.DataFrame, args: GenerateLinePlotArgs,
                color_column: str | None, literal_color: str | None):
        """One trace per series, dispatched on the subtype. `render_mode="svg"` keeps px.line from
        switching to WebGL traces past ~1000 points, which have no stackgroup and do not render everywhere."""
        common = {
            "x": args.x,
            "y": args.y,
            "color": color_column,
            "hover_name": args.hovername,
            "markers": args.markers,
            "render_mode": "svg",
            "title": args.title,
        }

        match args.kind:
            case "line" | "spline" | "step":
                shape = {"line": "linear", "spline": "spline", "step": args.step_shape or "hv"}[args.kind]
                fig = px.line(df, line_shape=shape, **common)
                if args.kind == "spline":
                    fig.update_traces(line_smoothing=args.smoothness)
            case "area":
                # px.area always stacks; overlaying plain fills instead keeps each series at its own values
                fig = px.line(df, **common)
                fig.update_traces(fill="tozeroy")
            case "stacked_area":
                fig = px.line(df, **common)
                fig.update_traces(stackgroup="1")

        fig.update_traces(line_width=args.width, connectgaps=args.connectgaps)
        if args.dash is not None:
            fig.update_traces(line_dash=args.dash)
        if literal_color is not None:
            fig.update_traces(line_color=literal_color, marker_color=literal_color)
        return fig

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib, because the PNG cannot be exported by plotly here.
    # The frame and the file are output.py's; the shape math (spline, steps, stacking) is this tool's.

    def _draw(self, df: pd.DataFrame, args: GenerateLinePlotArgs,
              color_column: str | None, literal_color: str | None, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame, one path per subtype."""
        sub = plotted_rows(df, args.x, color_column)
        x, labels = x_values(sub[args.x])
        sub = sub.assign(**{args.x: x})

        with png(png_file, args.title, args.x, args.y, category_labels=labels) as ax:
            if args.kind == "stacked_area":
                self._stacked(ax, sub, args, color_column)
            else:
                groups = [("", sub)] if color_column is None else list(sub.groupby(color_column, sort=False))
                for i, (label, frame) in enumerate(groups):
                    self._series(ax, frame, args, literal_color or COLORS[i % len(COLORS)], str(label))
                if color_column is not None:
                    ax.legend(title=color_column)

    def _series(self, ax, frame: pd.DataFrame, args: GenerateLinePlotArgs, color: str, label: str) -> None:
        xs = frame[args.x].to_numpy(dtype=float)
        ys = frame[args.y].to_numpy(dtype=float)
        # a spline cannot pass through missing values; connectgaps drops them for the other kinds
        if args.kind == "spline" or args.connectgaps:
            keep = np.isfinite(ys)
            xs, ys = xs[keep], ys[keep]

        style = {
            "color": color,
            "linewidth": args.width,
            "linestyle": _DASHES[args.dash] if args.dash else "-",
            "marker": "o" if args.markers else None,
            "markersize": 4,
            "label": label or None,
        }

        match args.kind:
            case "line":
                ax.plot(xs, ys, **style)
            case "area":
                ax.fill_between(xs, ys, 0, color=color, alpha=0.3, linewidth=0)
                ax.plot(xs, ys, **style)
            case "spline":
                ax.plot(*self._smooth(xs, ys), **style)
                if args.markers:
                    # markers belong on the data points, not on the dense interpolated curve
                    ax.plot(xs, ys, linestyle="none", marker="o", markersize=4, color=color)
            case "step":
                if (args.step_shape or "hv") == "vhv":
                    ax.plot(*self._vhv(xs, ys), **style)
                else:
                    ax.step(xs, ys, where=_STEPS[args.step_shape or "hv"], **style)
            case _:
                raise ValueError(f"'{args.kind}' is not a line-like kind")

    @staticmethod
    def _smooth(xs, ys):
        """Cubic spline through the points (plotly's 'spline' shape); a straight segment below four points."""
        points = pd.Series(ys, index=xs).groupby(level=0).mean()  # average repeated x so the curve stays a function
        if points.size < 4:
            return points.index.to_numpy(dtype=float), points.to_numpy()
        dense = np.linspace(points.index[0], points.index[-1], 20 * points.size)
        return dense, make_interp_spline(points.index.to_numpy(dtype=float), points.to_numpy(), k=3)(dense)

    @staticmethod
    def _vhv(xs, ys):
        """Vertical-horizontal-vertical: rises at each x to the mid-height, then across to the next one."""
        out_x, out_y = [xs[0]], [ys[0]]
        for x0, y0, x1, y1 in zip(xs, ys, xs[1:], ys[1:]):
            mid = (y0 + y1) / 2
            out_x += [x0, x1, x1]
            out_y += [mid, mid, y1]
        return out_x, out_y

    def _stacked(self, ax, sub: pd.DataFrame, args: GenerateLinePlotArgs, color_column: str) -> None:
        # one column per series; a series missing an x counts as zero there, which is how plotly stacks
        wide = sub.pivot_table(index=args.x, columns=color_column, values=args.y, aggfunc="mean", sort=False)
        x = wide.index.to_numpy(dtype=float)
        colors = [COLORS[i % len(COLORS)] for i in range(wide.shape[1])]

        ax.stackplot(x, [wide[column].fillna(0).to_numpy() for column in wide.columns],
                     labels=[str(column) for column in wide.columns], colors=colors)
        if args.markers:
            # markers sit on top of each band, i.e. on the cumulative boundary
            boundaries = wide.fillna(0).cumsum(axis=1)
            for color, column in zip(colors, wide.columns):
                ax.plot(x, boundaries[column].to_numpy(), linestyle="none", marker="o", markersize=4, color=color)
        ax.legend(title=color_column)
