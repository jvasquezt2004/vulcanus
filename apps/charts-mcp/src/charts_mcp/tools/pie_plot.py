from pathlib import Path
from typing import Literal

import pandas as pd
import plotly.express as px
from mcp_toolkit import Tool
from pydantic import BaseModel, Field

from ..output import COLORS, ChartResult, outputs, plotted_rows, png, resolve_color

TextInfo = Literal["label", "percent", "value", "label+percent", "label+value", "percent+value",
                   "label+percent+value", "none"]
TextPosition = Literal["inside", "outside", "auto", "none"]


class GeneratePiePlotArgs(BaseModel):
    dataset: Path = Field(description="Path to the CSV dataset the chart is built from.")
    out: Path = Field(description="Path where the chart files are saved, without file extension, e.g. /tmp/sales_pie.")
    names: str = Field(description="Name of the column with the label of each slice.")
    values: str = Field(description="Name of the numeric column with each slice's size.")
    color: str | None = Field(
        None,
        description="Either the name of a column that groups slices by color, or a CSS color applied to every slice. Defaults to "
        "`names`, so each slice gets its own color.",
    )
    hole: float = Field(
        0.0, ge=0.0, le=0.95,
        description="Radius of the centre hole as a fraction of the pie radius: 0 draws a pie, 0.4 a donut.",
    )
    pull: float = Field(
        0.0, ge=0.0, le=1.0,
        description="How far every slice is pulled away from the centre, as a fraction of the radius.",
    )
    textinfo: TextInfo = Field(
        "label+percent",
        description="What to write on the slices: 'label', 'percent', 'value', any '+' combination of them, or 'none'.",
    )
    textposition: TextPosition = Field(
        "auto",
        description="Where the slice text goes: 'inside', 'outside', 'auto' (plotly decides per slice) or 'none'.",
    )
    sort: bool = Field(True, description="Order the slices from largest to smallest.")
    title: str = Field(description="Title of the chart.")


class GeneratePiePlot(Tool[GeneratePiePlotArgs, ChartResult]):
    name = "generate_pie_plot"
    description = (
        "Generate a pie or donut chart from a CSV dataset. `hole` turns the pie into a donut, `pull` separates the slices, and "
        "`textinfo`/`textposition` control the labels. Saves both a PNG image and an HTML file."
    )

    def run(self, args: GeneratePiePlotArgs) -> ChartResult:
        df = pd.read_csv(args.dataset)
        color_column, literal_color = self._validate(df, args)

        png_file, html_file = outputs(args.out)
        self._figure(df, args, color_column, literal_color).write_html(str(html_file))
        self._draw(df, args, color_column, literal_color, png_file)

        return ChartResult(image_path=png_file, html_path=html_file)

    # ------------------------------------------------------------------ request checks

    @staticmethod
    def _validate(df: pd.DataFrame, args: GeneratePiePlotArgs) -> tuple[str | None, str | None]:
        """Check what the library does not: plotly reads the two columns itself, but a pie has no meaning with
        a non-numeric or negative size."""
        if not pd.api.types.is_numeric_dtype(df[args.values]):
            raise ValueError(f"Column '{args.values}' must be numeric to size the slices; got dtype '{df[args.values].dtype}'")
        if (df[args.values].dropna() < 0).any():
            raise ValueError(f"Column '{args.values}' has negative values; a pie can only show non-negative sizes")
        return resolve_color(df, args.color)

    # ------------------------------------------------------------------ interactive HTML

    def _figure(self, df: pd.DataFrame, args: GeneratePiePlotArgs,
                color_column: str | None, literal_color: str | None):
        fig = px.pie(df, names=args.names, values=args.values, color=color_column,
                     hole=args.hole, title=args.title)
        fig.update_traces(textinfo=args.textinfo, textposition=args.textposition, pull=args.pull, sort=args.sort)
        if literal_color and fig.data:
            labels = fig.data[0].labels
            n_slices = len(labels) if labels is not None else 0
            fig.update_traces(marker={"colors": [literal_color] * n_slices})
        return fig

    # ------------------------------------------------------------------ the PNG twin
    # The same request drawn with matplotlib; the frame, the axes and the file are output.py's.

    def _draw(self, df: pd.DataFrame, args: GeneratePiePlotArgs,
              color_column: str | None, literal_color: str | None, png_file: Path) -> None:
        """Draw the static twin of the request into the shared PNG frame."""
        sub = plotted_rows(df, args.names, args.values, color_column)
        if args.sort:
            sub = sub.sort_values(args.values, ascending=False)

        sizes = sub[args.values].to_numpy(dtype=float)
        labels = sub[args.names].astype(str).tolist()

        if literal_color:
            colors = [literal_color] * len(sizes)
        elif color_column:
            codes, _ = pd.factorize(sub[color_column])
            colors = [COLORS[int(code) % len(COLORS)] for code in codes]
        else:
            colors = [COLORS[i % len(COLORS)] for i in range(len(sizes))]

        with png(png_file, args.title, "", "") as ax:
            ax.pie(sizes,
                   labels=labels if "label" in args.textinfo else None,
                   colors=colors,
                   explode=[args.pull] * len(sizes),
                   autopct=self._autopct(args.textinfo, float(sizes.sum())),
                   startangle=90, counterclock=False,
                   wedgeprops={"width": 1 - args.hole} if args.hole else None,
                   textprops={"fontsize": 9})
            ax.set_aspect("equal")
            ax.set_axis_off()

    @staticmethod
    def _autopct(textinfo: TextInfo, total: float):
        """The inside label matplotlib writes, built from the same parts as plotly's textinfo."""
        if "value" not in textinfo and "percent" not in textinfo:
            return None

        def label(percent: float) -> str:
            parts = []
            if "value" in textinfo:
                parts.append(_number(percent / 100 * total))
            if "percent" in textinfo:
                parts.append(f"{percent:.1f}%")
            return "\n".join(parts)

        return label


def _number(value: float) -> str:
    """A compact slice label: 1234 becomes 1.234k, 12.5 stays 12.5."""
    return f"{value / 1000:g}k" if abs(value) >= 1000 else f"{value:g}"
