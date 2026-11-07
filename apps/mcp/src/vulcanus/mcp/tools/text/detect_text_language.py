from typing import Literal

from pydantic import BaseModel, Field

from vulcanus.mcp.local import Tool
from vulcanus.models.tongue.main import Tongue


class DetectTextLanguageArgs(BaseModel):
    text: str = Field(description="Text whose language should be identified; blank or unreadable text produces an empty result.")
    top_k: int = Field(3, ge=1, le=59, description="Maximum number of ranked language candidates to return, from 1 to 59.")


class LanguageCandidate(BaseModel):
    language: str = Field(description="Language identified by the model.")
    probability: float = Field(description="Model probability from 0 to 1; it can be overconfident for short text.")


class DetectTextLanguageResult(BaseModel):
    language: str | None = Field(description="Best language guess, or null when there is no readable text.")
    reliability: Literal["confident", "likely", "tentative", "empty"] = Field(
        description="Evidence-based reliability: confident, likely, tentative, or empty. Prefer this to probability."
    )
    too_close_to_call: bool = Field(description="Whether the two best candidates have probabilities within 0.12 of each other.")
    candidates: list[LanguageCandidate] = Field(description="Ranked language candidates, best first; empty when there is no readable text.")


class DetectTextLanguage(Tool[DetectTextLanguageArgs, DetectTextLanguageResult]):
    name = "detect_text_language"
    description = (
        "Identify the language of TEXT and return the best guess, reliability, ambiguity and ranked candidates. "
        "Trust reliability rather than probability, especially for short text. For spoken audio use detect_language instead."
    )

    def setup(self) -> None:
        self.tongue = Tongue.load()

    def run(self, args: DetectTextLanguageArgs) -> DetectTextLanguageResult:
        detection = self.tongue.detect(args.text, top_k=args.top_k)
        return DetectTextLanguageResult(
            language=detection.language,
            reliability=detection.reliability,
            too_close_to_call=detection.too_close_to_call,
            candidates=[LanguageCandidate(language=c.language, probability=c.probability) for c in detection.candidates],
        )
