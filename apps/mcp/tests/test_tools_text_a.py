import asyncio

import pytest
from pydantic import ValidationError

from vulcanus.mcp.tools.text.detect_text_language import DetectTextLanguage, DetectTextLanguageArgs
from vulcanus.mcp.tools.text.suggest_emoji import SuggestEmoji, SuggestEmojiArgs


@pytest.fixture(scope="module")
def language_tool():
    tool = DetectTextLanguage()
    tool.setup()
    return tool


@pytest.fixture(scope="module")
def emoji_tool():
    tool = SuggestEmoji()
    tool.setup()
    return tool


def test_detect_text_language_real_model(language_tool):
    result = language_tool.run(DetectTextLanguageArgs(text="kann ich das haben", top_k=1))
    assert result.language == "de"
    assert result.reliability in {"confident", "likely", "tentative"}
    assert len(result.candidates) == 1
    assert result.candidates[0].language == result.language
    empty = language_tool.run(DetectTextLanguageArgs(text="  123 "))
    assert empty.language is None and empty.reliability == "empty" and empty.candidates == []


def test_detect_text_language_execute(language_tool):
    result = asyncio.run(language_tool.execute({"text": "  123 ", "top_k": 2}))
    assert result.model_dump()["reliability"] == "empty"
    assert language_tool.definition.input_schema["properties"]["top_k"]["maximum"] == 59
    with pytest.raises(ValidationError):
        asyncio.run(language_tool.execute({"text": "hello", "top_k": 0}))


def test_suggest_emoji_real_model(emoji_tool):
    result = emoji_tool.run(SuggestEmojiArgs(text="go for a run", limit=1, skin_tone="medium"))
    assert result.suggestions[0].emoji == "🏃🏽"
    assert 0 < result.suggestions[0].confidence <= 1
    assert emoji_tool.run(SuggestEmojiArgs(text="  ")).suggestions == []


def test_suggest_emoji_execute(emoji_tool):
    result = asyncio.run(emoji_tool.execute({"text": "go for a run", "limit": 1, "skin_tone": "medium"}))
    assert result.model_dump()["suggestions"][0]["emoji"] == "🏃🏽"
    assert emoji_tool.definition.input_schema["properties"]["limit"]["maximum"] == 20
    with pytest.raises(ValidationError):
        asyncio.run(emoji_tool.execute({"text": "run", "skin_tone": "purple"}))
