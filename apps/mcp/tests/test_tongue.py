import json
from pathlib import Path

import pytest

from vulcanus.models.tongue.hashing import buckets, fnv1a
from vulcanus.models.tongue.main import Tongue
from vulcanus.models.tongue.normalize import normalize
from vulcanus.models.tongue.scripts import route

# Vectors copied from the Desert Ant Labs SDK test suite: the reference they hold every port to.
FIXTURES = Path(__file__).parent / "fixtures" / "tongue"


def vectors(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}_vectors.json").read_text())


def test_normalize_matches_the_reference():
    data = vectors("normalize")
    for case in data["cases"]:
        assert normalize(case["input"]) == case["output"], case["input"]


def test_fnv1a_matches_the_reference():
    for case in vectors("hashing")["fnv1a"]:
        assert fnv1a(case["input"]) == case["hash"], case["input"]


def test_ngram_bags_match_the_reference():
    data = vectors("hashing")
    for case in data["bags"]:
        expected = {int(k): v for k, v in case["bag"].items()}
        assert dict(buckets(case["normalized"], data["num_buckets"], data["ngram_orders"])) == expected, case["input"]


@pytest.fixture(scope="module")
def tongue():
    return Tongue.load()


def test_script_routing_matches_the_reference(tongue):
    for case in vectors("script")["cases"]:
        got = route(case["normalized"], tongue.meta["script_decisive"], tongue.meta["script_narrowing"])
        assert (got.verdict, got.candidates, got.script) == (case["verdict"], case["candidates"], case["script"]), case["input"]


def test_detection_matches_the_reference(tongue):
    data = vectors("detection")
    for case in data["cases"]:
        got = tongue.detect(case["input"])
        assert got.normalized == case["normalized"]
        assert got.language == case["language"], case["input"]
        assert got.reliability == case["reliability"], case["input"]
        assert got.too_close_to_call == case["isTooCloseToCall"], case["input"]
        assert [c.language for c in got.candidates] == case["candidateLanguages"], case["input"]
        for c, expected in zip(got.candidates, case["candidateProbabilities"]):
            # The reference adds float32 values in one fixed order and numpy sums pairwise, so
            # flat distributions differ by a few millionths. The fixture's own tolerance is 1e-6.
            assert c.probability == pytest.approx(expected, abs=1e-5), case["input"]


def test_empty_text_is_empty(tongue):
    got = tongue.detect("   123 ")
    assert got.reliability == "empty" and got.language is None
