"""The images each function of the model is fed, prepared exactly as in training (Pillow's resamplers)."""

from __future__ import annotations

import numpy as np
import numpy.typing as npt
from PIL import Image

R = Image.Resampling

# (name, height, width): a photo's sharpness is judged at the closest of these shapes
SHARP_SHAPES = [("4x3", 576, 768), ("3x4", 768, 576), ("16x9", 432, 768), ("9x16", 768, 432)]


def centre_crop(image: Image.Image, side: int = 384) -> Image.Image:
    """Scale so the short side is `side` (bicubic), then cut the centre square."""
    s = side / min(image.size)
    w, h = max(side, round(image.width * s)), max(side, round(image.height * s))
    scaled = image.resize((w, h), R.BICUBIC)
    x0, y0 = (w - side) // 2, (h - side) // 2
    return scaled.crop((x0, y0, x0 + side, y0 + side))


def squash(image: Image.Image, side: int = 384) -> Image.Image:
    """The whole frame, squeezed to a square (the aspect ratio is not kept)."""
    return image.resize((side, side), R.BICUBIC)


def letterbox(image: Image.Image, side: int = 768) -> tuple[Image.Image, float]:
    """The whole frame scaled to fit a `side` square (bilinear), parked top-left on grey 114. Also returns the scale."""
    s = side / max(image.size)
    scaled = image.resize((max(1, round(image.width * s)), max(1, round(image.height * s))), R.BILINEAR)
    canvas = Image.new("RGB", (side, side), (114, 114, 114))
    canvas.paste(scaled, (0, 0))
    return canvas, s


def face_crop(image: Image.Image, box: tuple[float, float, float, float], side: int = 128) -> Image.Image:
    """A square 1.4 times the face's longer side, centred on it, cut out (black outside the photo) and resized."""
    x0, y0, x1, y1 = box
    edge = 1.4 * max(x1 - x0, y1 - y0)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    left, top, right, bottom = round(cx - edge / 2), round(cy - edge / 2), round(cx + edge / 2), round(cy + edge / 2)
    cut = image.crop((left, top, left + max(1, right - left), top + max(1, bottom - top)))
    return cut.resize((side, side), R.BILINEAR)


def sharp(image: Image.Image) -> tuple[Image.Image, str]:
    """Greyscale at the shape closest to the photo's, with the name of the function that reads that shape."""
    ratio = image.height / image.width
    name, height, width = min(SHARP_SHAPES, key=lambda s: abs(s[1] / s[2] - ratio))
    return image.convert("L").resize((width, height), R.LANCZOS), f"sharp_{name}"


def tensor(image: Image.Image) -> npt.NDArray[np.float32]:
    """(1, channels, height, width) floats in 0..1."""
    pixels = np.asarray(image, dtype=np.float32) / np.float32(255)
    return ((pixels[None] if pixels.ndim == 2 else pixels.transpose(2, 0, 1))[None]).astype(np.float32)
