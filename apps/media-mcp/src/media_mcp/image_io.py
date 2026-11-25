"""Reading photos and writing PNG results."""

from __future__ import annotations

import os
import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps


@dataclass(frozen=True)
class Photo:
    rgb: Image.Image  # upright, "RGB"
    alpha: Image.Image | None  # the transparency the file already had, "L"
    icc_profile: bytes | None  # an RGB color profile, so wide-gamut photos keep their colors in the output


def load_photo(path: Path) -> Photo:
    """Decode a photo and apply its EXIF rotation. Animated files give their first frame."""
    with Image.open(path) as source:
        icc = source.info.get("icc_profile")
        image = ImageOps.exif_transpose(source)
        image.load()
    # A profile for another color space (CMYK, gray) would be wrong on the RGB pixels that are saved.
    if icc is not None and icc[16:20] != b"RGB ":
        icc = None
    if image.mode.startswith("I"):  # 16-bit grayscale: `convert` would clip it to white instead of scaling it
        image = Image.fromarray((np.asarray(image).clip(0, 65535) / 257).round().astype(np.uint8))
    alpha = None
    if "A" in image.getbands() or "transparency" in image.info:
        image = image.convert("RGBA")
        alpha = image.getchannel("A")
    rgb = image.convert("RGB")
    rgb.info.clear()  # nothing from the input (EXIF with its GPS position, for one) is copied into the results
    return Photo(rgb, alpha, icc)


def save_png(image: Image.Image, path: Path, *, overwrite: bool, icc_profile: bytes | None = None) -> None:
    """Write a PNG that appears complete or not at all. Without `overwrite` an existing file is never replaced."""
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.parent / f".media-{uuid.uuid4().hex}.png.part"
    try:
        # "xb" gives the user's usual permissions, which `tempfile` would narrow to owner-only.
        with open(partial, "xb") as file:
            image.save(file, format="PNG", icc_profile=icc_profile)
        if overwrite:
            os.replace(partial, path)
        else:
            _move_to_new_file(partial, path)
    finally:
        partial.unlink(missing_ok=True)


def _move_to_new_file(source: Path, destination: Path) -> None:
    """Move `source` to `destination`, raising FileExistsError if something is already there."""
    if os.name == "nt":
        os.rename(source, destination)  # on Windows, rename never replaces a file
        return
    try:
        os.link(source, destination)  # atomic, and fails if the destination exists
    except FileExistsError:
        raise
    except OSError:  # a filesystem without hard links (exFAT, some network shares)
        with open(source, "rb") as reader, open(destination, "xb") as writer:
            shutil.copyfileobj(reader, writer)
