from functools import cache

from pydantic import BaseModel, Field

from vulcanus.mcp.local import Tool
from vulcanus.models.toxic.main import Toxic
from vulcanus.models.toxic_en.main import ToxicEn


@cache
def _english() -> ToxicEn:
    return ToxicEn.load()


@cache
def _multilingual() -> Toxic:
    return Toxic.load()


class DetectToxicContentArgs(BaseModel):
    text: str = Field(description="Text to assess; only the first 128 model tokens are considered.")
    language: str | None = Field(None, description="ISO language code of the text, not auto-detected; use detect_text_language first if unknown. None uses multilingual default thresholds.")


class ContentHead(BaseModel):
    label: str = Field(description="Content or target category label.")
    score: float = Field(description="Model score from 0 to 1.")
    flagged: bool = Field(description="Whether the category meets its threshold.")


class DetectToxicContentResult(BaseModel):
    flagged: bool = Field(description="Whether any content category was flagged.")
    content: list[ContentHead] = Field(description="Scores and flags for HATEFUL, ABUSIVE and THREAT.")
    targets: list[ContentHead] = Field(description="Flagged target categories only; empty unless HATEFUL was flagged.")
    language: str | None = Field(description="The supplied ISO language code, or null for default thresholds.")
    engine: str = Field(description="Engine used: english or multilingual.")


class DetectToxicContent(Tool[DetectToxicContentArgs, DetectToxicContentResult]):
    name = "detect_toxic_content"
    description = (
        "Triage text for hateful, abusive or threatening content, returning content scores and flagged targets. "
        "This is triage, not a verdict: do not use it alone to remove content. Quoted hate, news and counter-speech can flag; "
        "false positives are high in some non-English languages. Text is cut at 128 tokens. "
        "Supported languages: en, de, fr, nl, pt, es, it, pl, da, sv, fi, hu, cs, sk, sl, hr, bg, el, ro, lt, lv, et, ga. "
        "Language is not detected: use detect_text_language first if unknown."
    )

    def run(self, args: DetectToxicContentArgs) -> DetectToxicContentResult:
        engine = "english" if args.language == "en" else "multilingual"
        model = _english() if engine == "english" else _multilingual()
        result = model.classify(args.text, language=args.language)
        return DetectToxicContentResult(
            flagged=result.flagged,
            content=[ContentHead(**head.model_dump()) for head in result.content],
            targets=[ContentHead(**head.model_dump()) for head in result.targets if head.flagged],
            language=result.language,
            engine=engine,
        )
