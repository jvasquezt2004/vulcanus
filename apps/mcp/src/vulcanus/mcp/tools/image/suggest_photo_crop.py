from pathlib import Path

from pydantic import BaseModel, Field

from vulcanus.core.image import load_image
from vulcanus.mcp.local import Tool
from vulcanus.mcp.tools.image.shared import AbsolutePath, eye
from vulcanus.models.eye.results import Box


class SuggestPhotoCropArgs(BaseModel):
    image_file: AbsolutePath = Field(description="Absolute path to the input image.")
    aspect: float = Field(gt=0, allow_inf_nan=False, description="Requested width divided by height, e.g. 1 for square or 1.7778 for 16:9; must be positive.")
    output_file: AbsolutePath | None = Field(None, description="Optional absolute path for saving the cropped image; omitted means no image is written.")


class PixelBox(BaseModel):
    x0: int = Field(description="Left edge in pixels.")
    y0: int = Field(description="Top edge in pixels.")
    x1: int = Field(description="Right edge in pixels, exclusive.")
    y1: int = Field(description="Bottom edge in pixels, exclusive.")


class SuggestPhotoCropResult(BaseModel):
    aspect: float = Field(description="Requested width-to-height aspect ratio; selected crop may be within 10% of it.")
    fractions: Box = Field(description="Crop edges as fractions of the upright image, with origin at top left.")
    pixels: PixelBox = Field(description="Crop edges in pixels of the upright image, with exclusive right and bottom edges.")
    output_file: Path | None = Field(description="Path to the saved crop, or null when not requested.")


class SuggestPhotoCrop(Tool[SuggestPhotoCropArgs, SuggestPhotoCropResult]):
    name = "suggest_photo_crop"
    heavy = True
    description = "Suggest an aspect-ratio crop as fractional and pixel coordinates, optionally saving the cropped image. For a full photo analysis use analyze_photo."

    def setup(self) -> None:
        self.eye = eye()

    def run(self, args: SuggestPhotoCropArgs) -> SuggestPhotoCropResult:
        image = load_image(args.image_file)
        analysis = self.eye.analyze(image, parts=("layout",))
        box = analysis.best_crop(args.aspect)
        if box is None:
            raise ValueError("No crop candidates found for this image")
        pixels = PixelBox(x0=round(box.x0 * image.width), y0=round(box.y0 * image.height),
                          x1=round(box.x1 * image.width), y1=round(box.y1 * image.height))
        if args.output_file is not None:
            args.output_file.parent.mkdir(parents=True, exist_ok=True)
            image.crop((pixels.x0, pixels.y0, pixels.x1, pixels.y1)).save(args.output_file)
        return SuggestPhotoCropResult(aspect=args.aspect, fractions=box, pixels=pixels, output_file=args.output_file)
