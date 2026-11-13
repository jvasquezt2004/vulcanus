"""Matrices and colormaps shared by the grid chart tools (contour, heatmap, imshow)."""

import numpy as np
import pandas as pd
from matplotlib import colormaps
from matplotlib.axes import Axes
from matplotlib.colors import Colormap
from plotly.colors import named_colorscales

# plotly's named scales are lowercase; a few matplotlib names have no plotly scale, so map them to the closest one
_PLOTLY_SCALES = {name.lower(): name for name in named_colorscales()}
_PLOTLY_SCALES.update({"coolwarm": "RdBu", "bwr": "Bluered", "seismic": "RdBu", "gray": "Greys", "grey": "Greys"})

# matplotlib colormap names are case-sensitive, so keep a lowercase index of them
_MATPLOTLIB = {name.lower(): name for name in colormaps}


def matrix(df: pd.DataFrame, x: str, y: str, z: str, *, sort: bool = False) -> pd.DataFrame:
    """Pivot long (x, y, z) rows into one row per y and one column per x; repeated cells are averaged."""
    return df.pivot_table(index=y, columns=x, values=z, aggfunc="mean", sort=sort)


def colormap(name: str) -> tuple[Colormap, str]:
    """The matplotlib colormap and the plotly colorscale name for one user-provided name.

    Matplotlib names are case-sensitive but people type them in every case, so look them up case-insensitively.
    Plotly's scale names are lowercase, with a few it spells differently (coolwarm, bwr and seismic do not exist
    there; they use the closest diverging scale instead)."""
    canonical = _MATPLOTLIB.get(name.lower())
    if canonical is None:
        raise ValueError(f"'{name}' is not a colormap; try e.g. 'viridis', 'magma', 'Blues' or 'RdBu'")
    return colormaps[canonical], _PLOTLY_SCALES.get(name.lower(), canonical.lower())


def thin(labels, most: int = 12) -> tuple[list[int], list[str]]:
    """Positions and texts for at most `most` ticks along a categorical axis."""
    every = max(1, len(labels) // most)
    return list(range(0, len(labels), every)), [str(label) for label in labels[::every]]


def draw_matrix(ax: Axes, wide: pd.DataFrame, cmap: Colormap, *, aspect: str = "auto", origin: str = "lower",
                text_auto: bool = False, colorbar: bool = True, label: str | None = None) -> None:
    """Draw a matrix as an image with its row/column labels, an optional colorbar and optional cell values.
    `origin` says where the first row goes: 'lower' like the y axis of a chart, 'upper' like a table or a picture."""
    data = wide.to_numpy(dtype=float)
    image = ax.imshow(data, aspect=aspect, origin=origin, cmap=cmap)
    ax.grid(False)

    x_positions, x_labels = thin(wide.columns)
    y_positions, y_labels = thin(wide.index)
    ax.set_xticks(x_positions, x_labels, rotation=30, ha="right")
    ax.set_yticks(y_positions, y_labels)

    if colorbar:
        ax.get_figure().colorbar(image, ax=ax, label=label)
    if text_auto:
        for row in range(data.shape[0]):
            for column in range(data.shape[1]):
                if np.isfinite(data[row, column]):
                    ax.text(column, row, f"{data[row, column]:g}", ha="center", va="center", fontsize=7,
                            color="black", bbox={"facecolor": "white", "alpha": 0.65, "pad": 1, "edgecolor": "none"})
