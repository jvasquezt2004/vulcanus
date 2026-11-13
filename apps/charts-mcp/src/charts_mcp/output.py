"""Output conventions shared by the chart tools.

Every tool takes a `color` argument, reads a CSV, and writes the same two files: an interactive HTML and a
static PNG next to it. Plotly draws the HTML; the PNG is matplotlib's Agg canvas, which needs no display,
browser, extra fonts or sockets, so it renders the same inside the desktop's Linux sandbox as anywhere else.
"""

from collections.abc import Iterator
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


class ChartResult(BaseModel):
    image_path: Path = Field(description="The path where the image of the chart was saved")
    html_path: Path = Field(description="The path where the html of the chart is saved, this is for rendering on ui so no need to read it if you are going to analyze")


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
