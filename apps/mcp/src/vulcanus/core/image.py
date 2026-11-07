from __future__ import annotations

from pathlib import Path

import numpy as np
import numpy.typing as npt
from PIL import Image, ImageOps

ImageInput = str | Path | Image.Image | npt.NDArray[np.uint8]


def load_image(image: ImageInput) -> Image.Image:
    """Return an upright RGB image from a path, a PIL image or an (h, w, 3|4) uint8 array.

    EXIF rotation is applied, and transparency is discarded (not composited), which is what
    the models were evaluated with.
    """
    if isinstance(image, (str, Path)):
        image = Image.open(image)
    elif not isinstance(image, Image.Image):
        image = Image.fromarray(np.asarray(image, dtype=np.uint8))
    return ImageOps.exif_transpose(image).convert("RGB")
