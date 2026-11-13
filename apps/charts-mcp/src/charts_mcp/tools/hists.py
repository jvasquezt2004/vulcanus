"""Binning, normalization and bar drawing shared by the histogram and distplot tools."""

from typing import Literal

import numpy as np
from matplotlib.axes import Axes

HistNorm = Literal["count", "percent", "probability", "density", "probability density"]

# histfunc names -> pandas aggregation names ('count' is not here: counting needs no value column)
AGGREGATIONS = {"sum": "sum", "avg": "mean", "min": "min", "max": "max"}


def bin_edges(values, bins: int) -> np.ndarray:
    """The bin boundaries numpy picks for these values and this many bins."""
    return np.histogram_bin_edges(values, bins=bins)


def bin_index(values, edges: np.ndarray) -> np.ndarray:
    """The 0-based bin of every value, clamped so the last boundary lands in the last bin."""
    return np.clip(np.digitize(values, edges[1:-1]), 0, len(edges) - 2)


def height_factor(count: int, width: float, histnorm: str) -> float:
    """Multiply raw counts by this to get the bar heights of the requested normalization."""
    match histnorm:
        case "percent":
            return 100.0 / count
        case "probability":
            return 1.0 / count
        case "density":
            return 1.0 / width
        case "probability density":
            return 1.0 / (count * width)
        case _:  # count
            return 1.0


def curve_factor(count: int, width: float, histnorm: str) -> float:
    """Multiply a probability-density curve (area 1) so it sits on the normalized bars."""
    match histnorm:
        case "percent":
            return 100.0 * width
        case "probability":
            return width
        case "density":
            return count
        case "probability density":
            return 1.0
        case _:  # count
            return count * width


def value_label(histfunc: str, column: str | None, histnorm: str) -> str:
    """A short name for the height axis: the normalization, or the aggregation applied to the y column."""
    return histnorm if histfunc == "count" else f"{histfunc}({column})"


def plotly_histnorm(histnorm: str) -> str | None:
    """plotly spells the default count normalization as an empty histnorm."""
    return None if histnorm == "count" else histnorm


def draw_bars(ax: Axes, edges: np.ndarray, series: list[tuple[str | None, np.ndarray, str]], *,
              mode: str = "group", horizontal: bool = False, alpha: float = 1.0) -> list:
    """Draw one set of bars per (label, heights, color) at the bins, grouped, stacked or overlaid."""
    width = float(edges[1] - edges[0])
    centers = (edges[:-1] + edges[1:]) / 2
    count = len(series)
    containers = []

    def bar(position, heights, *, size=width, bottom=None, **kwargs):
        if horizontal:
            return ax.barh(position, heights, height=size, left=bottom, **kwargs)
        return ax.bar(position, heights, width=size, bottom=bottom, **kwargs)

    match mode:
        case "overlay":
            for label, heights, color in series:
                containers.append(bar(centers, heights, color=color, alpha=alpha, label=label))
        case "stack" | "relative":
            bottom = np.zeros_like(centers)
            for label, heights, color in series:
                containers.append(bar(centers, heights, bottom=bottom, color=color, label=label))
                bottom = bottom + np.nan_to_num(heights)  # an empty bin (avg/min/max have no value there) adds nothing
        case _:  # group
            each = width / max(count, 1)
            for i, (label, heights, color) in enumerate(series):
                offset = (i - (count - 1) / 2) * each
                containers.append(bar(centers + offset, heights, size=each, color=color, label=label))
    return containers
