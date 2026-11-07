from pathlib import Path

from pydantic import BaseModel, Field

from vulcanus.mcp.local import Tool
from vulcanus.mcp.tools.audio.shared import transcribe


class TranscribeArgs(BaseModel):
    audio_file: Path = Field(description="Absolute path to the recording: wav, flac, mp3, ogg, m4a, mp4, webm... (a relative path is read from the server's folder, not yours)")
    out: Path | None = Field(None, description="Absolute path prefix of the file to write, without extension (default: next to the audio file, with its name)")


class TranscribeResult(BaseModel):
    text_file: Path = Field(description="The transcription, as plain text")
    duration: float = Field(description="Length of the recording, in seconds")
    word_count: int


class TranscribeAudio(Tool[TranscribeArgs, TranscribeResult]):
    heavy = True
    name = "transcribe_audio"
    description = "Transcribe speech in an audio or video file (25 European languages) into a text file. For the time of every word use get_word_timestamps."

    def run(self, args: TranscribeArgs) -> TranscribeResult:
        transcript = transcribe(args.audio_file)
        prefix = args.out or args.audio_file.with_suffix("")
        text_file = Path(f"{prefix}_transcription.txt")
        text_file.parent.mkdir(parents=True, exist_ok=True)
        text_file.write_text(transcript.text, encoding="utf-8")
        return TranscribeResult(text_file=text_file, duration=transcript.duration, word_count=len(transcript.words))
