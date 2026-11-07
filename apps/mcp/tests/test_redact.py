import math

import pytest

from vulcanus.core.unigram import RdtkTokenizer
from vulcanus.models.redact import chunks, deterministic, pipeline
from vulcanus.models.redact.main import DEFAULT_LABELS, LABELS, Redact
from vulcanus.models.redact.spans import Span

# Cases ported from the Desert Ant Labs SDK test suite. Offsets here count characters, where the SDK
# counts UTF-16 units, so an emoji (one character) is one position earlier than in their expectations.


def labels_of(text, **kwargs):
    return {s.label for s in deterministic.detect(text, **kwargs)}


def test_email_and_url():
    assert {"EMAIL", "URL"} <= labels_of("Reach me at anna.k@example.com or https://ex.com/x")


def test_credit_card_needs_a_valid_checksum_and_a_nearby_word():
    assert "CREDIT_CARD" in labels_of("charge my card 4539 1488 0343 6467")
    assert "CREDIT_CARD" not in labels_of("card 1234 5678 9012 3456")  # fails Luhn
    assert "CREDIT_CARD" not in labels_of("random 4539 1488 0343 6467 digits")  # no context


def test_iban():
    assert "BANK_ACCOUNT" in labels_of("IBAN GB29 NWBK 6016 1331 9268 19")


def test_iban_in_running_prose():
    for s in ["Mijn IBAN NL91ABNA0417164300 klopt niet", "Please refund to DE89370400440532013000 today", "Betaal naar BE68539007547034 alstublieft"]:
        assert "BANK_ACCOUNT" in labels_of(s), s
    text = "Mijn IBAN NL91ABNA0417164300 klopt niet"
    [span] = [s for s in deterministic.detect(text) if s.label == "BANK_ACCOUNT"]
    assert text[span.start : span.end] == "NL91ABNA0417164300"
    grouped = "My IBAN is NL91 ABNA 0417 1643 00"
    [span] = [s for s in deterministic.detect(grouped) if s.label == "BANK_ACCOUNT"]
    assert grouped[span.start : span.end] == "NL91 ABNA 0417 1643 00"
    assert "BANK_ACCOUNT" not in labels_of("NL91ABNA0417164300graag")  # running into a word is not an IBAN


def test_us_street_and_state():
    text = "mailed to 123 Any Street, Seattle, WA 98109"
    spans = pipeline.attach_state_codes(text, pipeline.redact_us_street(text, []))
    found = {(s.label, text[s.start : s.end]) for s in spans}
    assert ("BUILDING_NUMBER", "123") in found and ("STREET_NAME", "Any Street") in found and ("STATE", "WA") in found


def test_secondary_address():
    text = "123 Main St, Apt 4B"
    assert any(s.label == "SECONDARY_ADDRESS" and text[s.start : s.end] == "Apt 4B" for s in pipeline.redact_secondary_address(text, []))
    assert pipeline.redact_secondary_address("unit tests pass", []) == []


def test_unit_designator_needs_a_separator():
    for s in ["unit4", "Visma Nova en unit4 geven een foutmelding.", "We migrated from unit4 to Odoo last year."]:
        assert pipeline.redact_secondary_address(s, []) == [], s
    for s in ["Apt 4B", "apt 4b", "Suite 300", "Unit 12", "Ste 200", "Apt. 4B", "Suite #300"]:
        assert any(x.label == "SECONDARY_ADDRESS" for x in pipeline.redact_secondary_address(s, [])), s


def test_shouting_is_title_cased_for_the_model_without_shifting_offsets():
    assert pipeline.is_shouting("TONI BAN") and not pipeline.is_shouting("Toni Ban") and not pipeline.is_shouting("A")
    assert pipeline.model_input("TONI BAN") == "Toni Ban"
    assert pipeline.model_input("ТОНЕ ПУЛЕВ") == "Тоне Пулев"
    assert pipeline.model_input("JEAN-PIERRE DUPONT") == "Jean-Pierre Dupont"
    assert pipeline.model_input("Jan de Vries") == "Jan de Vries"
    for s in ["TONI BAN", "ТОНЕ ПУЛЕВ", "CTIRAD BENEŠ", "GROSSE STRAßE"]:
        assert len(pipeline.model_input(s)) == len(s), s


def test_casing_informativeness():
    assert not pipeline.casing_is_informative("TONI BAN BELDE OVER DE FACTUUR")
    assert not pipeline.casing_is_informative("Toni Ban Belde Over De Factuur")
    assert pipeline.casing_is_informative("Jan de Vries belde over de factuur")
    assert pipeline.casing_is_informative("TONI BAN")  # too few words to judge


def test_org_is_off_by_default():
    assert "ORG" in LABELS and "ORG" not in DEFAULT_LABELS and len(DEFAULT_LABELS) == len(LABELS) - 1


def test_name_repairs():
    text = "Maria de la Cruz called"
    spans = [Span(0, 5, "GIVEN_NAME"), Span(12, 16, "SURNAME")]  # "Maria" and "Cruz": the particles between are missed
    [joined] = pipeline.bridge_name_gaps(text, spans)
    assert text[joined.start : joined.end] == "Maria de la Cruz"
    assert pipeline.snap_spans("Ana-Maria", [Span(0, 3, "GIVEN_NAME")])[0].end == 9  # grows to the whole hyphenated word


def test_hysteresis_rescues_a_weak_name_beside_a_strong_one():
    text = "Anna Kovács"
    scored = [(Span(0, 4, "GIVEN_NAME"), 0.9), (Span(5, 11, "SURNAME"), 0.5)]
    assert len(pipeline.hysteresis(text, scored, 0.6)) == 2
    assert len(pipeline.hysteresis(text, [scored[1]], 0.6)) == 0  # alone it is not enough


def test_titles_are_not_part_of_a_name():
    text = "Dr. Emily Chen"
    [span] = pipeline.clean_spans(text, [Span(0, 14, "GIVEN_NAME")])
    assert text[span.start : span.end] == "Emily Chen"


def test_options_are_clamped():
    class Stub(Redact):
        def setup(self): ...

    stub = Stub.__new__(Stub)
    seen = []
    Stub._tag = lambda self, text, threshold: seen.append(threshold) or []
    stub.redact("x", min_confidence=-1)
    stub.redact("x", min_confidence=2)
    stub.redact("x", min_confidence=math.nan)
    assert seen == [0.0, 1.0, 0.6]


def test_tokenizer_rejects_truncated_data():
    for raw in (b"RDTK", b"\x00\x01\x02\x03\x04" * 5):
        with pytest.raises(ValueError):
            RdtkTokenizer(raw)


# --- chunking ----------------------------------------------------------------------------------------------


def chunk_texts(text, max_chars, carry):
    return [text[a:b] for a, b in chunks.ranges(text, max_chars, carry)]


def sentence_texts(text):
    return [text[a:b] for a, b in chunks.sentences(text)]


def test_chunks_pack_whole_sentences_and_carry_one():
    text = (
        "The shipment left Rotterdam on Tuesday. Our contact there is Sophie Dubois. "
        "She can be reached at the Prinsengracht 263 office in Amsterdam. Delivery is expected by Friday."
    )
    assert chunk_texts(text, 100, 1) == [
        "The shipment left Rotterdam on Tuesday. Our contact there is Sophie Dubois.",
        "Our contact there is Sophie Dubois. She can be reached at the Prinsengracht 263 office in Amsterdam.",
        "She can be reached at the Prinsengracht 263 office in Amsterdam. Delivery is expected by Friday.",
    ]
    assert len(chunk_texts(text, 100, 0)) == 2


def test_short_text_is_one_chunk():
    assert chunk_texts("Email Anna at anna@example.com.", 150, 1) == ["Email Anna at anna@example.com."]
    assert chunk_texts("", 150, 1) == []


def test_titles_and_initials_do_not_end_a_sentence():
    assert sentence_texts("Please call Dr. Emily Chen. She is in. Ask J. R. Smith too.") == ["Please call Dr. Emily Chen.", "She is in.", "Ask J. R. Smith too."]
    assert sentence_texts("Version 3.5 shipped. Done") == ["Version 3.5 shipped.", "Done"]


def test_lines_quotes_and_cjk():
    assert sentence_texts("Speaker 1: hi\nSpeaker 2: hello there") == ["Speaker 1: hi", "Speaker 2: hello there"]
    assert sentence_texts('He said "stop." Then he left!') == ['He said "stop."', "Then he left!"]
    assert sentence_texts("田中さんに会いました。明日は休みです。") == ["田中さんに会いました。", "明日は休みです。"]


def test_a_long_sentence_is_cut_at_words():
    words = " ".join(f"word{i}" for i in range(1, 61))
    out = chunk_texts(words, 50, 0)
    assert all(len(c) <= 50 for c in out) and " ".join(out) == words


def test_chunks_cover_the_text():
    text = "Anna met Bob at noon. " * 40 + "Thanks, Carl"
    for max_chars, carry in [(30, 0), (100, 1), (200, 2), (150, 1)]:
        covered = set()
        for a, b in chunks.ranges(text, max_chars, carry):
            assert b - a <= max_chars
            covered |= set(range(a, b))
        assert not [i for i in range(len(text)) if i not in covered and not text[i].isspace()]


# --- patterns only (the tagger is stubbed out) --------------------------------------------------------------


@pytest.fixture
def patterns_only(monkeypatch):
    """A Redact whose tagger finds nothing, so only the pattern layer acts."""
    monkeypatch.setattr(Redact, "_tag", lambda self, text, threshold: [])
    return Redact.__new__(Redact)


TEXT = "😀 call +34 600 100 200 or email me@x.com iban DE89370400440532013000 card 4539 1488 0343 6467"


def test_structured_and_phone_redactions_keep_their_ranges(patterns_only):
    result = patterns_only.redact(TEXT)
    assert result.redacted_text == "😀 call [PHONE_1] or email [EMAIL_1] iban [BANK_ACCOUNT_1] card [CREDIT_CARD_1]"
    assert [i.label for i in result.items] == ["PHONE", "EMAIL", "BANK_ACCOUNT", "CREDIT_CARD"]
    assert [i.original for i in result.items] == ["+34 600 100 200", "me@x.com", "DE89370400440532013000", "4539 1488 0343 6467"]
    assert [i.confidence for i in result.items] == [0.92, 1, 1, 1]
    assert all(TEXT[i.start : i.end] == i.original for i in result.items)
    assert result.restore(result.redacted_text) == TEXT


def test_a_label_filter_leaves_the_rest_visible(patterns_only):
    result = patterns_only.redact(TEXT, labels={"PHONE"})
    assert result.redacted_text == "😀 call [PHONE_1] or email me@x.com iban DE89370400440532013000 card 4539 1488 0343 6467"
    assert [i.label for i in result.items] == ["PHONE"] and result.items[0].confidence == 0.92


# --- with the real model ------------------------------------------------------------------------------------


@pytest.fixture(scope="module")
def redact():
    return Redact.load()


def test_the_readme_example(redact):
    result = redact.redact("Call Anna Kovács at anna@example.hu, IBAN GB29NWBK60161331926819")
    assert result.redacted_text == "Call [GIVEN_NAME_1] [SURNAME_1] at [EMAIL_1], IBAN [BANK_ACCOUNT_1]"


def test_end_to_end(redact):
    result = redact.redact("Email Anna Kovács at anna@example.hu.")
    assert "[EMAIL_1]" in result.redacted_text and "anna@example.hu" not in result.redacted_text


def test_the_tagger_finds_names(redact):
    result = redact.redact("Email Anna Kovács at anna@example.hu.", min_confidence=0.1)
    assert any(i.label == "GIVEN_NAME" and i.original == "Anna" for i in result.items)
    assert "Anna" not in result.redacted_text


def test_label_filter(redact):
    result = redact.redact("Call +34 600 100 200 or email me@x.com", labels={"PHONE"})
    assert all(i.label == "PHONE" for i in result.items)
    assert "[PHONE_1]" in result.redacted_text and "me@x.com" in result.redacted_text


def test_reversible_round_trip(redact):
    result = redact.redact("Email anna@example.hu and bob@example.hu about the invoice.")
    assert [i.label for i in result.items].count("EMAIL") == 2
    assert "[EMAIL_1]" in result.redacted_text and "[EMAIL_2]" in result.redacted_text and "example.hu" not in result.redacted_text
    restored = result.restore("Please contact [EMAIL_1] (cc [EMAIL_2]) regarding the invoice.")
    assert "anna@example.hu" in restored and "bob@example.hu" in restored and "[EMAIL_" not in restored


def test_names_survive_multi_sentence_text(redact):
    text = (
        "Hi team, quick update on the Henderson account. I spoke with Rachel Adams this morning and she confirmed the renewal. "
        "Tom Becker from finance will send the invoice on Friday. If anything changes, ping me or Olivia Park. Thanks, Daniel"
    )
    result = redact.redact(text)
    for name in ["Rachel", "Adams", "Tom", "Becker", "Olivia", "Park", "Daniel"]:
        assert name not in result.redacted_text, f"{name} leaked: {result.redacted_text}"
    assert result.restore(result.redacted_text) == text  # placeholders are numbered across chunks
    assert len({i.placeholder for i in result.items}) == len(result.items)


def test_an_address_is_taken_apart(redact):
    result = redact.redact("She lives at 123 Any Street, Apt 4B, Seattle, WA 98109.")
    assert {i.label for i in result.items} >= {"BUILDING_NUMBER", "STREET_NAME", "SECONDARY_ADDRESS", "STATE", "ZIP_CODE"}
