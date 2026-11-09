from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from mcp_toolkit import Tool, report_progress
from vulcanus.models.clear.main import BROADCAST_LUFS, PODCAST_LUFS, STREAMING_LUFS, Clear

LOUDNESS = {"podcast": PODCAST_LUFS, "streaming": STREAMING_LUFS, "broadcast": BROADCAST_LUFS, "off": None}


class EnhanceSpeechArgs(BaseModel):
    audio_file: Path = Field(description="Absolute path to the audio or video recording (relative paths are read from the server's folder)")
    style: Literal["studio", "natural"] = Field("studio", description="studio: removes the most noise and echo and leaves silences near zero, for solo podcasts, voiceover and tutorials; natural: keeps room tone and breaths, for interviews and treated rooms")
    loudness: Literal["podcast", "streaming", "broadcast", "off"] = Field("podcast", description="Loudness to normalize to: podcast is -19 LUFS (Apple Podcasts), streaming -14 (Spotify, YouTube), broadcast -23 (EBU R128); off keeps the level the model produced. Raising the level is capped at 9 dB so noise is not amplified: a very quiet recording ends below the target")
    strength: float = Field(1.0, ge=0, le=1, description="How much of the cleanup to apply, from 0 (the original) to 1 (fully cleaned); lower it to keep more of the original sound")
    out: Path | None = Field(None, description="Absolute output path prefix without extension; default is next to the audio file with its name")


class EnhanceSpeechResult(BaseModel):
    enhanced_file: Path = Field(description="Path to the cleaned recording: 48 kHz mono WAV, 16-bit")
    duration: float = Field(description="Recording duration in seconds")
    style: str = Field(description="The style that was applied")
    input_loudness_lufs: float | None = Field(description="Loudness of the cleaned audio before normalizing, in LUFS; null when loudness is off or there was no speech to measure")
    output_loudness_lufs: float | None = Field(description="Loudness of the saved file in LUFS; null when it is silent or shorter than 0.4 s")
    true_peak_dbfs: float | None = Field(description="Highest level of the saved file in dBFS, between samples; null when it is silent")


class EnhanceSpeech(Tool[EnhanceSpeechArgs, EnhanceSpeechResult]):
    name = "enhance_speech"
    heavy = True
    description = ("Clean up a speech recording: remove background noise and room echo, then normalize the loudness, and write the result as a new 48 kHz mono WAV next to the original. "
                   "Use it on meetings, calls, phone and laptop recordings before sharing or transcribing them. "
                   "It treats music and sound effects as noise and pulls them down, it does not separate overlapping speakers, and it does not transcribe; for words use transcribe_audio.")

    def setup(self) -> None:
        self.models: dict[str, Clear] = {}

    def run(self, args: EnhanceSpeechArgs) -> EnhanceSpeechResult:
        model = self.models.get(args.style)
        if model is None:
            model = self.models[args.style] = Clear.load(variant=args.style)  # a style is only downloaded when it is asked for
        result = model.enhance(
            args.audio_file,
            strength=args.strength,
            loudness=LOUDNESS[args.loudness],
            progress=lambda done, total: report_progress(done, total, f"Cleaned {done / total:.0%} of the recording"),
        )
        prefix = args.out or args.audio_file.with_suffix("")
        enhanced_file = result.save(f"{prefix}_enhanced.wav")
        return EnhanceSpeechResult(enhanced_file=enhanced_file, duration=result.duration, style=result.variant,
                                   input_loudness_lufs=result.input_lufs, output_loudness_lufs=result.output_lufs,
                                   true_peak_dbfs=result.true_peak_dbfs)
