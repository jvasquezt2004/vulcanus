import pytest

from vulcanus.models.emo.main import Emo
from vulcanus.models.emo.skin import apply_skin_tone

# Expected values come from the Desert Ant Labs SDK test suite.


def test_skin_tones():
    assert apply_skin_tone("🏃", "medium") == "🏃🏽"
    assert apply_skin_tone("🧑‍🍳", "dark") == "🧑🏿‍🍳"
    assert apply_skin_tone("✍️", "light") == "✍🏻"
    assert apply_skin_tone("🐕", "medium") == "🐕"      # not a person: unchanged
    assert apply_skin_tone("🏃🏽", None) == "🏃🏽"        # no preference: untouched
    assert apply_skin_tone("🏃🏽", "dark") == "🏃🏿"       # an existing tone is replaced


@pytest.fixture(scope="module")
def emo():
    return Emo.load()


def emojis(emo, text, limit=5):
    return [s.emoji for s in emo.suggest(text, limit=limit)]


def test_vietnamese_pieces_are_reachable(emo):
    # `▁một` is id 688 composed / 39184 decomposed; only the composed form is reachable via NFKC
    assert emo.tokenizer.encode("một") == [688]
    assert emo.tokenizer.encode("ở") == [1493]
    assert emo.tokenizer.encode("một") == emo.tokenizer.encode("một")


def test_english_predictions(emo):
    assert set(emojis(emo, "Pay my bills")) & {"💰", "💳", "🧾", "🏦", "📄"}
    assert set(emojis(emo, "walk the dog")) & {"🐕", "🐾", "🚶"}
    assert "✈️" in emojis(emo, "book a flight to Tokyo")


def test_multilingual_predictions(emo):
    assert set(emojis(emo, "犬の散歩")) & {"🐕", "🐾"}
    assert set(emojis(emo, "café con leche")) & {"☕", "🍵", "🥛"}


def test_ranking_and_blank_input(emo):
    results = emo.suggest("Pay my bills", limit=3)
    assert len(results) == 3
    assert results[0].confidence >= results[1].confidence >= results[2].confidence
    assert all(0 <= r.confidence <= 1 for r in results)
    assert emo.suggest("   ") == []


def test_skin_tone_is_applied_to_suggestions(emo):
    assert emo.suggest("go for a run", limit=1)[0].emoji == "🏃"
    assert emo.suggest("go for a run", limit=1, skin_tone="medium")[0].emoji == "🏃🏽"
