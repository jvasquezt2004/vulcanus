import json
from pathlib import Path

import numpy as np
import pytest

from vulcanus.models.gist.channel import Post, channel_topics
from vulcanus.models.gist.features import ngram_features, pool_embeddings
from vulcanus.models.gist.main import Gist

# Oracles copied from the Desert Ant Labs SDK test suite: the reference tokenizer ids and feature
# vectors for a handful of texts, written by the Python implementation the model was trained with.
FIXTURES = Path(__file__).parent / "fixtures" / "gist"
TOKENS = json.loads((FIXTURES / "gist-sdk-oracle.json").read_text())
FEATURES = json.loads((FIXTURES / "gist-feature-oracle.json").read_text())


@pytest.fixture(scope="module")
def gist():
    return Gist.load()


def test_tokenizer_matches_the_reference(gist):
    for case in TOKENS:
        assert gist.tokenizer.encode(case["text"]) == case["ids"], case["text"]


def test_semantic_stream_matches_the_reference(gist):
    meta = gist.embedding_meta
    for case in FEATURES:
        pooled = pool_embeddings(gist.tokenizer.encode(case["text"]), gist.embedding, scale=meta["scale"], normalize=meta["normalize"])
        assert pooled.shape == (len(case["emb"]),)
        assert np.abs(pooled - np.array(case["emb"])).max() < 1e-3, case["text"]


def test_lexical_stream_matches_the_reference():
    for case in FEATURES:
        vector = ngram_features(case["text"], 8192)
        expected = {int(k): v for k, v in case["ngram_nz"].items()}
        assert set(np.flatnonzero(vector)) == set(expected), case["text"]
        for index, value in expected.items():
            assert vector[index] == pytest.approx(value, abs=1e-4), (case["text"], index)


def test_classify(gist):
    scores = gist.scores("How to start a podcast with just your iPhone")
    assert len(scores) == 36 and all(0 <= p <= 1 for p in scores.values())
    topics = gist.classify("How to start a podcast with just your iPhone", top_k=3)
    assert 1 <= len(topics) <= 3
    assert [t.score for t in topics] == sorted((t.score for t in topics), reverse=True)
    assert gist.classify("zzzz qqqq", top_k=3)  # the best topic is always returned


def test_channel_rollup():
    posts = [Post(topics={"technology": 0.9, "business": 0.1}), Post(topics={"technology": 0.8, "finance": 0.2}), Post(topics={"technology": 0.7, "business": 0.3})]
    [top, *rest] = channel_topics(posts)
    assert top.slug == "technology" and top.post_count == 3
    assert sum(t.share for t in [top, *rest]) == pytest.approx(1.0)
    assert channel_topics(posts[:2]) == []  # too few posts to characterize a channel
