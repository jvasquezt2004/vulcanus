import json
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from vulcanus.mcp.local import Tool
from vulcanus.models.uhm.main import Uhm


class FindFillerSoundsArgs(BaseModel):
    audio_file: Path = Field(description="Absolute path to the audio or video recording (relative paths are read from the server's folder)")
    bias: Literal["recall", "balanced", "precision"] = Field("balanced", description="recall: find more fillers but more false alarms, for manual review; balanced: default tradeoff; precision: fewer false alarms, for automatic cutting")
    out: Path | None = Field(None, description="Absolute output path prefix without extension; default is next to the audio file with its name")


class FillerPreview(BaseModel):
    start: float = Field(description="Start time in seconds from the beginning of the recording")
    end: float = Field(description="End time in seconds from the beginning of the recording")
    confidence: float = Field(description="Filler confidence score from 0 to 1")


class FindFillerSoundsResult(BaseModel):
    fillers_file: Path = Field(description="Path to JSON list of fillers with start and end in seconds and confidence from 0 to 1")
    count: int = Field(description="Number of detected filler sounds")
    duration: float = Field(description="Recording duration in seconds")
    fillers_per_minute: float = Field(description="Detected fillers per minute of recording")
    first_fillers: list[FillerPreview] = Field(description="First up to five detected fillers, in chronological order")


class FindFillerSounds(Tool[FindFillerSoundsArgs, FindFillerSoundsResult]):
    name = "find_filler_sounds"
    heavy = True
    description = ("Find where filler sounds such as uh, um and hmm occur without a transcript; write their times and confidence to JSON and return a summary. "
                   "It does not identify which kind of filler occurred and was trained on English. For spoken words instead, use transcribe_audio or get_word_timestamps.")

    def setup(self) -> None:
        self.uhm = Uhm.load()

    def run(self, args: FindFillerSoundsArgs) -> FindFillerSoundsResult:
        detection = self.uhm.detect(args.audio_file, bias=args.bias)
        prefix = args.out or args.audio_file.with_suffix("")
        fillers_file = Path(f"{prefix}_filler_sounds.json")
        fillers_file.parent.mkdir(parents=True, exist_ok=True)
        fillers_file.write_text(json.dumps([f.model_dump() for f in detection.fillers], indent=4), encoding="utf-8")
        count = len(detection.fillers)
        return FindFillerSoundsResult(fillers_file=fillers_file, count=count, duration=detection.duration,
                                      fillers_per_minute=count * 60 / detection.duration if detection.duration else 0.0,
                                      first_fillers=[FillerPreview(**f.model_dump()) for f in detection.fillers[:5]])
