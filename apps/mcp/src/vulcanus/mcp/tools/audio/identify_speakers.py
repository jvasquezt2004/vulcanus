import json
from pathlib import Path

from pydantic import BaseModel, Field

from vulcanus.mcp.local import Tool
from vulcanus.models.who.main import Who


class IdentifySpeakersArgs(BaseModel):
    audio_file: Path = Field(description="Absolute path to the audio or video recording (relative paths are read from the server's folder)")
    min_speaker_share: float = Field(0.05, ge=0, le=1, description="Minimum fraction of recording duration spoken by a speaker, from 0 to 1; default 0.05 drops barely heard speakers that may be splits")
    out: Path | None = Field(None, description="Absolute output path prefix without extension; default is next to the audio file with its name")


class SpeakerTotal(BaseModel):
    speaker: int = Field(description="Estimated speaker number, starting at 0 in order of first appearance")
    speaking_seconds: float = Field(description="Sum of this speaker's turn durations in seconds")
    share: float = Field(description="Speaking seconds divided by recording duration; overlapping speakers can make shares sum to more than 1")


class IdentifySpeakersResult(BaseModel):
    turns_file: Path = Field(description="Path to JSON list of turns, each with speaker, start and end in seconds")
    speaker_count: int = Field(description="Estimated number of retained speakers")
    duration: float = Field(description="Recording duration in seconds")
    speakers: list[SpeakerTotal] = Field(description="Speaking seconds and recording share for each retained speaker")


class IdentifySpeakers(Tool[IdentifySpeakersArgs, IdentifySpeakersResult]):
    name = "identify_speakers"
    heavy = True
    description = ("Estimate who spoke when in an audio or video file, writing speaker turns to JSON and returning speaking totals. "
                   "Speaker labels do not identify people and the speaker count is an estimate; a short single-voice recording may yield no speakers. "
                   "This does not transcribe speech; use transcribe_audio or get_word_timestamps for words.")

    def setup(self) -> None:
        self.who = Who.load()

    def run(self, args: IdentifySpeakersArgs) -> IdentifySpeakersResult:
        diarization = self.who.diarize(args.audio_file).keeping_speakers(args.min_speaker_share)
        prefix = args.out or args.audio_file.with_suffix("")
        turns_file = Path(f"{prefix}_speaker_turns.json")
        turns_file.parent.mkdir(parents=True, exist_ok=True)
        turns_file.write_text(json.dumps([t.model_dump(include={"speaker", "start", "end"}) for t in diarization.turns], indent=4), encoding="utf-8")
        totals = [0.0] * diarization.speaker_count
        for turn in diarization.turns:
            totals[turn.speaker] += turn.duration
        speakers = [SpeakerTotal(speaker=i, speaking_seconds=seconds, share=seconds / diarization.duration if diarization.duration else 0.0)
                    for i, seconds in enumerate(totals)]
        return IdentifySpeakersResult(turns_file=turns_file, speaker_count=diarization.speaker_count, duration=diarization.duration, speakers=speakers)
