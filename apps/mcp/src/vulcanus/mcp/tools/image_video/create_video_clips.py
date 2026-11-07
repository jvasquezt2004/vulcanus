import json
from pathlib import Path
import subprocess
import tempfile

from pydantic import BaseModel, Field, field_validator

from vulcanus.mcp.local import Tool, report_progress
from vulcanus.mcp.tools.audio.shared import transcribe
from vulcanus.mcp.tools.image_video.shared import clip_times, executable, probe, sentences_from_words
from vulcanus.models.clips.main import Clips


class CreateVideoClipsArgs(BaseModel):
    media_file: Path = Field(description="Absolute path to an audio or video file readable by ffmpeg.")
    limit: int | None = Field(5, ge=1, le=100, description="Maximum number of clips, 1–100; null selects automatically. Smaller is faster.")
    padding: float = Field(0.25, ge=0, le=10, description="Lead-in and tail padding in seconds, 0–10; reduced between neighboring clips to avoid overlap.")
    precise: bool = Field(True, description="Re-encode for frame-accurate cuts; false copies streams quickly and losslessly but boundaries can snap to keyframes.")
    out: Path | None = Field(None, description="Absolute output folder path; defaults to <media stem>_clips beside the media.")

    @field_validator("media_file", "out")
    @classmethod
    def absolute_path(cls, value: Path | None) -> Path | None:
        if value is not None and not value.is_absolute():
            raise ValueError("path must be absolute")
        return value


class ClipSummary(BaseModel):
    file: Path
    start: float = Field(description="Requested clip start in source media, seconds.")
    end: float = Field(description="Requested clip end in source media, seconds.")
    duration: float = Field(description="Requested duration in seconds; stream-copy cuts can differ due to keyframes.")
    score: float
    percentile: float
    text: str


class CreateVideoClipsResult(BaseModel):
    output_folder: Path
    index_file: Path | None = Field(description="JSON index path, or null when no clips are produced.")
    clip_count: int
    clips: list[ClipSummary]
    message: str = Field(description="Outcome and any container fallback.")


def output_format(extension: str, video: bool, precise: bool) -> tuple[str, list[str]]:
    ext = extension.lower()
    if not precise:
        return ext or (".mkv" if video else ".mka"), ["-c", "copy"]
    if video:
        return (ext if ext in {".mp4", ".mkv", ".mov"} else ".mp4"), ["-c:v", "libx264", "-c:a", "aac"]
    codecs = {".wav": "pcm_s16le", ".flac": "flac", ".mp3": "libmp3lame", ".ogg": "libvorbis", ".opus": "libopus", ".m4a": "aac", ".mp4": "aac", ".mkv": "aac", ".mka": "aac"}
    if ext not in codecs:
        ext = ".m4a"
    return ext, ["-vn", "-c:a", codecs[ext]]


class CreateVideoClips(Tool[CreateVideoClipsArgs, CreateVideoClipsResult]):
    heavy = True
    name = "create_video_clips"
    description = "Create actual audio or video clips ranked best first and non-overlapping. Ranking quality is unmeasured on this build. Slow on long media; needs ffmpeg and ffprobe. Cut boundaries follow transcript sentences in languages supported by Voz (see docs/models/voz.md). No speech or fewer than three sentences returns zero clips and writes no files. Stream-copy boundaries may snap to keyframes."

    def setup(self) -> None:
        self.model = Clips.load()

    def run(self, args: CreateVideoClipsArgs) -> CreateVideoClipsResult:
        ffmpeg = executable("ffmpeg")
        duration, video = probe(args.media_file)
        folder = args.out or args.media_file.parent / f"{args.media_file.stem}_clips"
        report_progress(0, None, "Transcribing media")
        transcript = transcribe(args.media_file)
        sentences = sentences_from_words(transcript.words)
        if len(sentences) < 3:
            return CreateVideoClipsResult(output_folder=folder, index_file=None, clip_count=0, clips=[], message="No speech or fewer than three sentences; no clips created.")
        report_progress(0, None, "Ranking transcript sentences")
        clips = self.model.clips([s.text for s in sentences], limit=args.limit)
        if not clips:
            return CreateVideoClipsResult(output_folder=folder, index_file=None, clip_count=0, clips=[], message="No clips selected; no files created.")
        times = clip_times(clips, sentences, duration or transcript.duration, args.padding)
        ext, codecs = output_format(args.media_file.suffix, video, args.precise)
        index = folder / f"{args.media_file.stem}_clips.json"
        summaries = []
        folder.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".clips-", dir=folder) as temp:
            tempdir = Path(temp)
            records = []
            for rank, (clip, (start, end)) in enumerate(zip(clips, times), 1):
                name = f"{args.media_file.stem}_clip_{rank:02d}{ext}"
                dest = folder / name
                if dest.resolve() == args.media_file.resolve():
                    raise ValueError("Output would overwrite input media")
                report_progress(rank - 1, len(clips), f"Cut clip {rank} of {len(clips)}")
                command = [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y"]
                if not args.precise:
                    command += ["-ss", str(start)]
                command += ["-i", str(args.media_file)]
                if args.precise:
                    command += ["-ss", str(start)]
                command += ["-t", str(end - start), "-map", "0:v:0?", "-map", "0:a:0?", *codecs, str(tempdir / name)]
                result = subprocess.run(command, capture_output=True, text=True)
                if result.returncode:
                    raise RuntimeError(f"Failed to cut clip {rank} ({name}): {result.stderr[-2000:]}")
                record = dict(id=rank, file=str(dest), start=start, end=end, duration=end - start, score=clip.score, percentile=clip.percentile, text=clip.text)
                records.append(record)
                summaries.append(ClipSummary(**(record | {"text": clip.text[:497] + "..." if len(clip.text) > 500 else clip.text})))
            (tempdir / index.name).write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
            for record in records:
                (tempdir / Path(record["file"]).name).replace(record["file"])
            (tempdir / index.name).replace(index)
        fallback = f" Re-encoding used {ext} instead of {args.media_file.suffix}." if ext != args.media_file.suffix.lower() else ""
        return CreateVideoClipsResult(output_folder=folder, index_file=index, clip_count=len(summaries), clips=summaries, message="Clips created." + fallback)
