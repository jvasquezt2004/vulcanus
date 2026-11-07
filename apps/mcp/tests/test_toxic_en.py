import pytest

from vulcanus.models.toxic_en.main import ToxicEn


@pytest.fixture(scope="module")
def toxic_en():
    return ToxicEn.load()


def flagged(result):
    return {h.label for h in result.content if h.flagged}


def test_friendly_text_is_clean(toxic_en):
    result = toxic_en.classify("Have a lovely day, thanks for the help!", language="en")
    assert not result.flagged and result.targets == []


def test_insult_is_abusive(toxic_en):
    assert "ABUSIVE" in flagged(toxic_en.classify("You idiot", language="en"))


def test_threat_is_a_threat(toxic_en):
    assert "THREAT" in flagged(toxic_en.classify("I will kill you tomorrow", language="en"))


def test_it_is_a_different_model_from_the_multilingual_one(toxic_en):
    assert toxic_en.meta["base_model"] != "FacebookAI/xlm-roberta-base"
