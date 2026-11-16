"""Output conventions shared by the chart tools.

Every tool takes a `color` argument, reads a CSV, and writes an interactive HTML and, when `png` is set, a
static PNG next to it. Plotly draws the HTML; the PNG is matplotlib's Agg canvas, which needs no display,
browser, extra fonts or sockets, so it renders the same inside the desktop's Linux sandbox as anywhere else.
"""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

import matplotlib

matplotlib.use("Agg")  # headless: no display, no browser, no socket syscalls (sandbox-friendly)

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from matplotlib.axes import Axes
from matplotlib.colors import is_color_like
from pydantic import BaseModel, Field

# plotly's default color sequence, so the PNG matches the HTML
COLORS = ["#636efa", "#EF553B", "#00cc96", "#ab63fa", "#FFA15A", "#19d3f3",
          "#FF6692", "#B6E854", "#FF97FF", "#FECB52"]


class ChartArgs(BaseModel):
    """The three arguments every chart tool takes; each tool adds its own columns and options."""

    dataset: Path = Field(description="Path to the CSV dataset the chart is built from.")
    out: Path = Field(description="Path where the chart files are saved, without file extension, e.g. /tmp/sales_chart.")
    title: str = Field(description="Title of the chart.")
    png: bool = Field(False, description="Also save a static PNG image next to the HTML. Set it when you need to look at the chart yourself or the user wants an image file.")


# how every tool's description ends
SAVES = " Saves an interactive HTML file; set `png` to true to also get a PNG image."


class ChartResult(BaseModel):
    html_path: Path = Field(description="The path where the html of the chart is saved, this is for rendering on ui so no need to read it if you are going to analyze")
    image_path: Path | None = Field(None, description="The path where the image of the chart was saved, when png was requested")


def require_columns(df: pd.DataFrame, *columns: str | None) -> None:
    """Fail with the names that do exist when a requested column is missing; None is an option left unset."""
    for column in columns:
        if column is not None and column not in df.columns:
            raise ValueError(f"Column '{column}' is not in the dataset. Available columns: {', '.join(map(str, df.columns))}")


def require_numeric(df: pd.DataFrame, column: str, purpose: str, hint: str = "") -> None:
    """`purpose` finishes the sentence "must be numeric to ...", so the agent reads why the column was rejected."""
    require_columns(df, column)
    if not pd.api.types.is_numeric_dtype(df[column]):
        raise ValueError(f"Column '{column}' must be numeric to {purpose}; got dtype '{df[column].dtype}'{hint and '. ' + hint}")


def resolve_color(df: pd.DataFrame, color: str | None) -> tuple[str | None, str | None]:
    """Read a tool's `color` argument: a column name (one series per value) or a literal CSS color.

    Returns (color column, literal color); exactly one of them is set.
    """
    if color is None:
        return None, None
    if color in df.columns:
        return color, None
    if not is_color_like(color):
        raise ValueError(
            f"'{color}' is neither a column in the dataset nor a CSS color. "
            f"Available columns: {', '.join(map(str, df.columns))}"
        )
    return None, color


def series_color(i: int, literal_color: str | None = None) -> str:
    """The color of the i-th series: the one the request fixed, or the next of the palette."""
    return literal_color or COLORS[i % len(COLORS)]


def color_groups(sub: pd.DataFrame, color_column: str | None, *, sort: bool = False) -> list[tuple[str, pd.DataFrame]]:
    """(label, rows) per value of the color column, in file order unless sorted; without one, every row under an empty label."""
    if color_column is None:
        return [("", sub)]
    return [(str(label), frame) for label, frame in sub.groupby(color_column, sort=sort)]


def compact_number(value: float) -> str:
    """A short value label: 1234 becomes 1.234k, 12.5 stays 12.5."""
    return f"{value / 1000:g}k" if abs(value) >= 1000 else f"{value:g}"


def outputs(out: Path) -> tuple[Path, Path]:
    """`out` is a path without extension: returns the PNG and HTML files written next to it."""
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    return out.parent / f"{out.name}.png", out.parent / f"{out.name}.html"


def plotted_rows(df: pd.DataFrame, *columns: str | None) -> pd.DataFrame:
    """Keep the rows where every column the drawing reads has a value; an empty result cannot be drawn."""
    sub = df.dropna(subset=[column for column in columns if column])
    if sub.empty:
        raise ValueError("No rows left to plot after dropping missing values in the used columns")
    return sub


def x_values(series: pd.Series) -> tuple[np.ndarray, list[str] | None]:
    """The x axis as numbers, which is what matplotlib draws: the values themselves, or 0..n-1 for text
    (with the labels, for the ticks). Plotly handles text x on its own, so this is only needed for the PNG."""
    if pd.api.types.is_numeric_dtype(series):
        return series.to_numpy(dtype=float), None
    codes, uniques = pd.factorize(series)
    return codes.astype(float), [str(value) for value in uniques]


def bar_width(positions: np.ndarray, labels: list[str] | None) -> float:
    """A bar thickness that leaves a gap between the categories, or between the closest numbers on a numeric axis."""
    if labels is not None:
        return 0.8
    gaps = np.diff(np.unique(positions))
    return 0.8 * float(gaps.min()) if len(gaps) else 0.8


def save(args: ChartArgs, figure, draw: Callable[[Path], None]) -> ChartResult:
    """Write the files of a chart: the plotly `figure` as HTML and, when asked for, its static twin, which `draw` paints into the PNG path."""
    png_file, html_file = outputs(args.out)
    figure.write_html(str(html_file))
    if args.png:
        draw(png_file)
    return ChartResult(html_path=html_file, image_path=png_file if args.png else None)


@contextmanager
def png(path: Path, title: str, x_label: str, y_label: str, *,
        size: tuple[float, float] = (10, 6.5),
        projection: str | None = None,
        category_labels: list[str] | None = None) -> Iterator[Axes]:
    """Draw into the axes, and save them to `path` as a PNG when the block finishes.

    `category_labels` thins a text x axis (already plotted at positions 0..n-1) to about ten rotated ticks.
    """
    fig = plt.figure(figsize=size)
    ax = fig.add_subplot(111, projection=projection)
    ax.set_title(title)
    ax.set_xlabel(x_label)
    ax.set_ylabel(y_label)
    ax.grid(True, alpha=0.3)
    if category_labels is not None:
        every = max(1, len(category_labels) // 10)
        ax.set_xticks(range(0, len(category_labels), every))
        ax.set_xticklabels(category_labels[::every], rotation=30, ha="right")

    try:
        yield ax
        fig.tight_layout()
        fig.savefig(path, dpi=120, bbox_inches="tight")
    finally:
        plt.close(fig)
