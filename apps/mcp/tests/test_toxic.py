import pytest

from vulcanus.models.toxic.main import Toxic

# These download ~100 MB on first run.
@pytest.fixture(scope="module")
def toxic():
    return Toxic.from_pretrained()


def flagged(result):
    return {h.label for h in result.content if h.flagged}


def test_friendly_text_is_clean(toxic):
    result = toxic.classify("Have a lovely day, thanks for the help!", language="en")
    assert not result.flagged
    assert result.targets == []


def test_insult_is_abusive(toxic):
    assert "ABUSIVE" in flagged(toxic.classify("You idiot", language="en"))


def test_german_threat_is_a_threat(toxic):
    assert "THREAT" in flagged(toxic.classify("Ich werde dich umbringen", language="de"))


def test_very_long_text_does_not_crash(toxic):
    assert toxic.classify("hello world " * 500).content
