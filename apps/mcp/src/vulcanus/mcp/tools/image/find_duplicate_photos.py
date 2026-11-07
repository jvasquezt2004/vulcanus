from pydantic import BaseModel, Field, model_validator

from vulcanus.mcp.local import Tool
from vulcanus.mcp.tools.image.shared import AbsolutePath, eye
from vulcanus.models.eye.results import duplicates


class FindDuplicatePhotosArgs(BaseModel):
    image_files: list[AbsolutePath] = Field(min_length=2, description="At least two absolute paths to photos to compare.")
    capture_times: list[float] | None = Field(None, description="Capture timestamps in seconds, one per image in the same order; restricts groups to nearby capture times.")

    @model_validator(mode="after")
    def matching_times(self):
        if self.capture_times is not None and len(self.capture_times) != len(self.image_files):
            raise ValueError("capture_times must have one timestamp per image")
        return self


class DuplicateGroup(BaseModel):
    files: list[AbsolutePath] = Field(description="Near-duplicate absolute paths ordered best first.")
    keep: AbsolutePath = Field(description="Best photo to keep from this group.")


class FindDuplicatePhotosResult(BaseModel):
    groups: list[DuplicateGroup] = Field(description="Near-duplicate groups, each ordered best first.")
    ungrouped: list[AbsolutePath] = Field(description="Input paths not in a duplicate group, in input order.")


class FindDuplicatePhotos(Tool[FindDuplicatePhotosArgs, FindDuplicatePhotosResult]):
    name = "find_duplicate_photos"
    heavy = True
    description = "Find groups of near-duplicate photos and the best photo to keep in each; optionally restrict matches by capture time. For a single photo's detailed tags use analyze_photo."

    def setup(self) -> None:
        self.eye = eye()

    def run(self, args: FindDuplicatePhotosArgs) -> FindDuplicatePhotosResult:
        photos = [self.eye.analyze(path, parts=("photo", "faces")) for path in args.image_files]
        indices = duplicates(photos, dates=args.capture_times)
        grouped = {index for group in indices for index in group}
        return FindDuplicatePhotosResult(
            groups=[DuplicateGroup(files=[args.image_files[i] for i in group], keep=args.image_files[group[0]]) for group in indices],
            ungrouped=[path for i, path in enumerate(args.image_files) if i not in grouped],
        )
