from pathlib import Path

from vulcanus.models.ear.main import Ear
from vulcanus.mcp.local import Tool

from pydantic import BaseModel, Field

class DetectLanguageArgs(BaseModel):
    audio_file: Path = Field(description="Path to the recording: wav, flac, mp3, ogg, m4a, mp4, webm...")

class DetectLanguageResult(BaseModel):
    language: str | None = Field(description="The detected language on the audio, it may not detect any language")
    confidence: float = Field(description="The confidence on the language detected")

class DetectLanguage(Tool[DetectLanguageArgs, DetectLanguageResult]):
    name = "detect_language"
    description = "Detect the language being spoken in an audio file, getting the language and the confidence on that language, if the confidence is too low, take with caution the result"

    def setup(self) -> None:
        self.ear = Ear.load()

    def run(self, args: DetectLanguageArgs) -> DetectLanguageResult:
        language = self.ear.identify(args.audio_file)
        return DetectLanguageResult(language=language.language, confidence=language.confidence)
