from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from vulcanus.mcp.local import Tool
from vulcanus.mcp.tools.image.shared import AbsolutePath, eye
from vulcanus.models.eye.results import CUTOFF, Detection, Scores


class AnalyzePhotoArgs(BaseModel):
    image_file: AbsolutePath = Field(description="Absolute path to the input image.")
    parts: list[Literal["photo", "layout", "faces", "sharpness"]] = Field(
        default_factory=lambda: ["photo", "layout", "faces", "sharpness"],
        description="Parts to compute: photo runs photo tagging; layout runs photo plus layout; faces runs detection and per-face models; sharpness runs a separate model. Tags needing an omitted part are ABSENT, not false.",
    )
    max_faces: int = Field(20, ge=0, description="Maximum number of faces to analyze.")
    strictness: Literal["recommended", "strict"] = Field("recommended", description="Tag cutoff: recommended is 0.5, strict is 0.9.")
    out: AbsolutePath | None = Field(None, description="Absolute output path prefix without extension; defaults to the image path without extension.")


class AnalyzePhotoResult(BaseModel):
    analysis_file: Path = Field(description="Path to the complete analysis JSON.")
    kind: str | None = Field(description="Photo type, or null if photo was omitted.")
    top_tags: list[str] = Field(description="Up to 20 highest-confidence tags at or above the selected cutoff.")
    scores: Scores | None = Field(description="Aesthetic, keeper, and cover percentiles from 0 to 1, or null if unavailable.")
    rotation: int | None = Field(description="Clockwise correction in degrees, or null if none detected or unavailable.")
    face_count: int | None = Field(description="Number of detected faces, or null if faces were omitted.")
    face_tags: list[list[str]] | None = Field(description="Per-face tags at or above the selected cutoff, or null if faces were omitted.")
    people: list[Detection] | None = Field(description="People detections with confidence and bounding boxes as image fractions; null if layout omitted.")
    pets: list[Detection] | None = Field(description="Pet detections with confidence and bounding boxes as image fractions; null if layout omitted.")
    sensitive: bool | None = Field(description="Whether the sensitive tag clears the cutoff, or null if not computed.")
    blurry: bool | None = Field(description="Whether the blurry tag clears the cutoff, or null if not computed.")


class AnalyzePhoto(Tool[AnalyzePhotoArgs, AnalyzePhotoResult]):
    name = "analyze_photo"
    heavy = True
    description = ("Analyze a photo's content, quality, faces and sensitive tags; save the full analysis and return a compact summary. "
                   "Keep-or-delete tags are the least reliable and are suggestions only; use strict for automatic decisions. "
                   "For nudity review use check_image_safety; for crops use suggest_photo_crop.")

    def setup(self) -> None:
        self.eye = eye()

    def run(self, args: AnalyzePhotoArgs) -> AnalyzePhotoResult:
        analysis = self.eye.analyze(args.image_file, parts=args.parts, max_faces=args.max_faces)
        prefix = args.out or args.image_file.with_suffix("")
        output = Path(f"{prefix}_analysis.json")
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(analysis.model_dump_json(), encoding="utf-8")
        cutoff = CUTOFF[args.strictness]
        flag = lambda tag: None if analysis.confidence(tag) is None else analysis.has(tag, args.strictness)
        return AnalyzePhotoResult(
            analysis_file=output, kind=analysis.kind, top_tags=analysis.tags(args.strictness)[:20], scores=analysis.scores,
            rotation=analysis.rotation, face_count=None if analysis.faces is None else len(analysis.faces),
            face_tags=None if analysis.faces is None else [sorted((k for k, v in face.confidences.items() if v >= cutoff), key=lambda k: -face.confidences[k]) for face in analysis.faces],
            people=analysis.people, pets=analysis.pets, sensitive=flag("sensitive"), blurry=flag("blurry"),
        )
