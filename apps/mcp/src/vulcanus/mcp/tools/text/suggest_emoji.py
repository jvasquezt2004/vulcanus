from typing import Literal

from pydantic import BaseModel, Field

from vulcanus.mcp.local import Tool
from vulcanus.models.emo.main import Emo


class SuggestEmojiArgs(BaseModel):
    text: str = Field(description="Short task, calendar entry or message to suggest emoji for; blank text returns no suggestions.")
    limit: int = Field(3, ge=1, le=20, description="Maximum number of emoji suggestions to return, from 1 to 20.")
    skin_tone: Literal["light", "medium_light", "medium", "medium_dark", "dark"] | None = Field(
        None, description="Optional skin tone: light, medium_light, medium, medium_dark or dark; only affects applicable emoji."
    )


class EmojiSuggestion(BaseModel):
    emoji: str = Field(description="Suggested emoji, with the requested skin tone when applicable.")
    confidence: float = Field(description="Model score from 0 to 1, a share of the distribution over all emoji.")


class SuggestEmojiResult(BaseModel):
    suggestions: list[EmojiSuggestion] = Field(description="Emoji suggestions in descending confidence order; empty for blank text.")


class SuggestEmoji(Tool[SuggestEmojiArgs, SuggestEmojiResult]):
    name = "suggest_emoji"
    description = (
        "Suggest emoji for a short task, calendar entry or message, returning ranked emoji and confidence scores. "
        "Do not use for language identification; use detect_text_language instead."
    )

    def setup(self) -> None:
        self.emo = Emo.load()

    def run(self, args: SuggestEmojiArgs) -> SuggestEmojiResult:
        suggestions = self.emo.suggest(args.text, limit=args.limit, skin_tone=args.skin_tone)
        return SuggestEmojiResult(suggestions=[EmojiSuggestion(emoji=s.emoji, confidence=s.confidence) for s in suggestions])
