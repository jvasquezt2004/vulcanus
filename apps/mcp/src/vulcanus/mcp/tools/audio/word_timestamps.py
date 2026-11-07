import json
from pathlib import Path

from pydantic import BaseModel, Field

from vulcanus.mcp.local import Tool
from vulcanus.models.align.main import Align, WordTiming
from vulcanus.models.ear.main import Ear
from vulcanus.mcp.tools.audio.shared import transcribe


class WordTimestampsArgs(BaseModel):
    audio_file: Path = Field(description="Absolute path to the recording: wav, flac, mp3, ogg, m4a, mp4, webm... (a relative path is read from the server's folder, not yours)")
    language: str | None = Field(None, description="Language spoken, as an ISO code. Leave it out and it is detected from the audio. Times are only refined for de, en, es, fr, it, ja, ko, pt and zh")
    out: Path | None = Field(None, description="Absolute path prefix of the file to write, without extension (default: next to the audio file, with its name)")


class WordTimestampsResult(BaseModel):
    timestamps_file: Path = Field(description="JSON list of {text, start, end, refined} per word, in seconds")
    word_count: int
    language: str = Field(description="The language the times were refined for")
    language_detected: bool = Field(description="True when the language was detected from the audio, False when it was given")
    refined_count: int = Field(description="How many words had their times corrected against the audio")


class GetWordTimestamps(Tool[WordTimestampsArgs, WordTimestampsResult]):
    heavy = True
    name = "get_word_timestamps"
    description = "Get the time every word is spoken in an audio or video file. Saves a JSON file with each word and its start and end, corrected against the audio. The language is detected automatically."

    def setup(self):
        self.align = Align.load()
        self.ear = Ear.load()

    def run(self, args: WordTimestampsArgs) -> WordTimestampsResult:
        transcript = transcribe(args.audio_file)
        rough = [WordTiming(text=w.text, start=w.start, end=w.end) for w in transcript.words]
        language = args.language or self.ear.identify(args.audio_file).language or "und"  # "und": none found, the times stay as they are
        refined = self.align.refine(rough, args.audio_file, language=language)
        prefix = args.out or args.audio_file.with_suffix("")
        timestamps_file = Path(f"{prefix}_word_timestamps.json")
        timestamps_file.parent.mkdir(parents=True, exist_ok=True)
        timestamps_file.write_text(json.dumps([w.model_dump() for w in refined], indent=4, ensure_ascii=False), encoding="utf-8")
        return WordTimestampsResult(timestamps_file=timestamps_file, word_count=len(refined), language=language, language_detected=args.language is None,
                                    refined_count=sum(w.refined for w in refined))
