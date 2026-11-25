import os
import unicodedata
from itertools import count
from pathlib import Path
from typing import Annotated, Literal

import numpy as np
from mcp_toolkit import Tool
from PIL import ImageChops
from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from media_mcp.image_io import load_photo, save_png
from media_mcp.models.eraser import Eraser


def _absolute(path: Path) -> Path:
    if not path.is_absolute():
        raise ValueError("path must be absolute")
    return path


def _png(path: Path) -> Path:
    if path.suffix.lower() != ".png":
        raise ValueError("path must end in .png")
    return path


AbsolutePath = Annotated[Path, AfterValidator(_absolute)]
PngPath = Annotated[Path, AfterValidator(_absolute), AfterValidator(_png)]


class RemoveBackgroundArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    image_file: AbsolutePath = Field(description="Absolute path to the input photo: JPEG, PNG, WebP, GIF, BMP or TIFF.")
    output_file: PngPath | None = Field(None, description="Absolute path for the transparent PNG. Default: <name>_cutout.png next to the input, numbered if that name is taken.")
    mask_file: PngPath | None = Field(None, description="Absolute path to also save the alpha matte as a grayscale PNG.")
    overwrite: bool = Field(False, description="Replace output_file or mask_file if they already exist. The input photo and files under default names are never replaced.")


class RemoveBackgroundResult(BaseModel):
    output_file: Path = Field(description="The saved RGBA PNG with a transparent background.")
    mask_file: Path | None = Field(description="The saved alpha matte, or null when not requested.")
    width: int = Field(description="Width of the upright photo in pixels.")
    height: int = Field(description="Height of the upright photo in pixels.")
    foreground_fraction: float = Field(description="Share of pixels kept (more than half opaque), 0 to 1. Close to 0 or 1 usually means no clear subject was found: look at the result before using it.")
    backend: Literal["mlx", "onnx"] = Field(description="The runtime used: mlx on Apple Silicon, onnx elsewhere.")


def _same_file(a: Path, b: Path) -> bool:
    """Whether two paths name one file, including through links, `..` and case-insensitive filesystems."""
    try:
        return os.path.samefile(a, b)
    except OSError:  # at least one does not exist yet
        return a.resolve() == b.resolve()


def _spelling(path: Path) -> str:
    """The resolved path with case and Unicode form (composed or decomposed accents) evened out, as macOS compares
    names. Needed for files that do not exist yet, which `samefile` cannot compare."""
    decomposed = unicodedata.normalize("NFD", str(path.resolve()))
    return unicodedata.normalize("NFC", decomposed.casefold())


def _taken(path: Path) -> bool:
    return path.exists() or path.is_symlink()


def default_output(image_file: Path, mask_file: Path | None) -> Path:
    """photo.jpg -> photo_cutout.png, then photo_cutout_2.png, ...: the default never replaces a file."""
    for n in count(1):
        suffix = "" if n == 1 else f"_{n}"
        candidate = image_file.with_name(f"{image_file.stem}_cutout{suffix}.png")
        if not _taken(candidate) and (mask_file is None or _spelling(candidate) != _spelling(mask_file)):
            return candidate
    raise AssertionError("unreachable")


class RemoveBackground(Tool[RemoveBackgroundArgs, RemoveBackgroundResult]):
    name = "remove_background"
    heavy = True
    description = (
        "Remove the background from a photo: cut out the main subject (a product, person, animal or object) and save "
        "it as a transparent PNG, optionally with its alpha mask. Best on product photos and portraits with one clear "
        "subject; weaker on busy scenes, hair, thin or transparent things, and it cannot pick one particular object "
        "among several. The model is licensed for non-commercial use only (CC BY-NC 4.0)."
    )

    def setup(self) -> None:
        self.eraser = Eraser.load()

    def run(self, args: RemoveBackgroundArgs) -> RemoveBackgroundResult:
        if not args.image_file.is_file():
            raise ValueError(f"image_file: no file at {args.image_file}")
        for name, path in (("output_file", args.output_file), ("mask_file", args.mask_file)):
            if path is None:
                continue
            if _same_file(path, args.image_file):
                raise ValueError(f"{name}: it is the input photo, which is never replaced")
            if path.is_dir():
                raise ValueError(f"{name}: {path} is a folder")
            if not args.overwrite and _taken(path):
                raise ValueError(f"{name}: {path} already exists; choose another path or set overwrite")
        output_file = args.output_file or default_output(args.image_file, args.mask_file)
        # Ignoring case and Unicode form is too strict on some systems and right on others; two names that close are a
        # mistake anyway.
        if args.mask_file and (_same_file(args.mask_file, output_file) or _spelling(args.mask_file) == _spelling(output_file)):
            raise ValueError("mask_file: it must differ from output_file")

        photo = load_photo(args.image_file)
        mask = self.eraser.matte(photo.rgb)
        if photo.alpha is not None:  # pixels that were already transparent stay so: their hidden colors must not reappear
            mask = ImageChops.multiply(mask, photo.alpha)
        cutout = photo.rgb.copy()
        cutout.putalpha(mask)

        # `overwrite` is about paths the caller named. A default name was free when it was chosen, but the model takes
        # a while and another run may have created it since: never replace it, take the next number.
        while True:
            try:
                save_png(cutout, output_file, overwrite=args.overwrite and args.output_file is not None, icc_profile=photo.icc_profile)
                break
            except FileExistsError:
                if args.output_file is not None or not _taken(output_file):
                    raise
                output_file = default_output(args.image_file, args.mask_file)
        if args.mask_file:
            save_png(mask, args.mask_file, overwrite=args.overwrite)

        return RemoveBackgroundResult(
            output_file=output_file, mask_file=args.mask_file, width=mask.width, height=mask.height,
            foreground_fraction=round(float((np.asarray(mask) > 127).mean()), 4), backend=self.eraser.backend,
        )
