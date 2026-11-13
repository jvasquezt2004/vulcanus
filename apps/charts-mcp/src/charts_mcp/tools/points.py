"""Marker drawing shared by the scatter and bubble tools, which differ only in how the size is picked."""

import numpy as np
import pandas as pd
from matplotlib.axes import Axes

from ..output import COLORS

# above this many values, a numeric color column becomes a continuous colorbar instead of a legend
MAX_LEGEND_GROUPS = 20


def marker_sizes(values: pd.Series, size_max: float) -> np.ndarray:
    """Marker areas in points²: the largest value gets a marker `size_max` wide (plotly's size_max), the
    smallest a twelfth of that, and area grows with the value so the bubbles read as a scale."""
    s_max = size_max ** 2
    s_min = s_max / 12
    span = values.max() - values.min()
    scaled = (values - values.min()) / span if span > 0 else pd.Series(np.full(len(values), 0.5), index=values.index)
    return s_min + (s_max - s_min) * scaled.to_numpy() ** 0.5


def draw_points(ax: Axes, sub: pd.DataFrame, x: str, y: str, z: str | None,
                color_column: str | None, literal_color: str | None) -> None:
    """Draw the rows of `sub` as markers, reading the pre-computed `_size` column for their areas."""

    def area(frame: pd.DataFrame):
        sizes = frame["_size"]
        # matplotlib draws a scalar `s` with a slightly different path than a per-point array, so keep the
        # scalar whenever every marker is the same size and only switch to an array for real bubbles
        return sizes.iloc[0] if sizes.nunique(dropna=False) == 1 else sizes

    def plot(frame: pd.DataFrame, **kwargs):
        if z is not None:
            return ax.scatter(frame[x], frame[y], frame[z], s=area(frame), alpha=0.75, depthshade=True,
                              edgecolors="white", linewidths=0.4, **kwargs)
        return ax.scatter(frame[x], frame[y], s=area(frame), alpha=0.75, edgecolors="white", linewidths=0.4, **kwargs)

    if literal_color:
        plot(sub, color=literal_color)
        return

    if color_column:
        series = sub[color_column]
        if pd.api.types.is_numeric_dtype(series) and series.nunique() > MAX_LEGEND_GROUPS:
            colored = plot(sub, c=series, cmap="viridis")
            if z is None and colored is not None:  # a 3d colorbar would need a scene tweak, skip it
                ax.get_figure().colorbar(colored, ax=ax, label=color_column)
            return
        for i, (group, frame) in enumerate(sub.groupby(color_column, sort=True)):
            plot(frame, color=COLORS[i % len(COLORS)], label=str(group))
        ax.legend(title=color_column, loc="best", frameon=True)
        return

    plot(sub, color=COLORS[0])
