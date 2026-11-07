from __future__ import annotations

from typing import Literal

import numpy as np
import numpy.typing as npt
from PIL import Image

SIDE = 384
ZOOMS = (0.85, 0.70, 0.55)

Quality = Literal["fast", "balanced", "accurate"]
Crop = npt.NDArray[np.uint8]


def crops(image: Image.Image, quality: Quality) -> list[Crop]:
    """The (384, 384, 3) crops the model scores for one RGB image.

    - fast: one square from the center, as wide as the short side.
    - balanced: four tiles. Tile 0 is the whole image centered on a black square; tiles 1-3 are
      center squares of 85%, 70% and 55% of the short side, so zoomed-in detail is seen too.
    - accurate: those four tiles, each followed by its mirror image.

    All resizing is Pillow's bilinear filter, because that is what the model was evaluated with.
    """
    width, height = image.size
    short, long = min(width, height), max(width, height)

    def center_square(size: int) -> Image.Image:
        left, top = (width - size) // 2, (height - size) // 2
        return image.crop((left, top, left + size, top + size))

    if quality == "fast":
        squares = [center_square(short)]
    else:
        letterbox = Image.new("RGB", (long, long))
        letterbox.paste(image, ((long - width) // 2, (long - height) // 2))
        squares = [letterbox] + [center_square(int(short * zoom)) for zoom in ZOOMS]

    tiles = [np.asarray(square.resize((SIDE, SIDE), Image.Resampling.BILINEAR)) for square in squares]
    if quality != "accurate":
        return tiles
    return [variant for tile in tiles for variant in (tile, tile[:, ::-1])]
