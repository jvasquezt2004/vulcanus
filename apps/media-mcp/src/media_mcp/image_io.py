"""Reading photos and writing PNG results."""

from __future__ import annotations

import ctypes
import errno
import os
import sys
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
        samples = np.asarray(image)
        transparent = image.info.get("transparency")  # a PNG's tRNS: the one 16-bit value that is see-through
        image = Image.fromarray((samples.clip(0, 65535) / 257).round().astype(np.uint8))
        if transparent is not None:  # compared before scaling, which gives neighbouring values the same 8 bits
            image.putalpha(Image.fromarray(np.where(samples == transparent, 0, 255).astype(np.uint8)))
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
        _rename_to_new_file(source, destination)


def _rename_to_new_file(source: Path, destination: Path) -> None:
    """Rename atomically, never replacing: `renamex_np` on macOS, `renameat2` on Linux. Where neither works, fail:
    writing into the destination itself could leave half a file under its final name."""
    libc = ctypes.CDLL(None, use_errno=True)
    paths = os.fsencode(source), os.fsencode(destination)
    if sys.platform == "darwin":
        failed = libc.renamex_np(*paths, 0x4)  # RENAME_EXCL
    elif hasattr(libc, "renameat2"):
        at_cwd = -100  # AT_FDCWD
        failed = libc.renameat2(at_cwd, paths[0], at_cwd, paths[1], 0x1)  # RENAME_NOREPLACE
    else:
        failed, _ = -1, ctypes.set_errno(errno.ENOSYS)
    if not failed:
        return
    code = ctypes.get_errno()
    if code in (errno.ENOSYS, errno.EINVAL, errno.ENOTSUP, errno.EOPNOTSUPP):
        raise OSError(code, "this drive cannot create a file without the risk of replacing one (usual for exFAT and "
                            "FAT32 on macOS). Save to another drive with output_file, or set output_file and overwrite", str(destination))
    raise OSError(code, os.strerror(code), str(destination))  # EEXIST becomes FileExistsError
