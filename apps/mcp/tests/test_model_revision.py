"""A model whose weights repo changed layout upstream must not break the code written against the old layout."""

import re

from vulcanus_redact import model as model_module
from vulcanus.models.toxic.main import Toxic
from vulcanus.models.toxic_en.main import ToxicEn


def test_models_follow_main_unless_they_pin_a_revision():
    assert model_module.Model.revision == "main"


def test_toxic_is_pinned_to_the_revision_its_code_was_written_for():
    assert re.fullmatch(r"[0-9a-f]{40}", Toxic.revision)  # a commit, not a moving branch


def test_from_pretrained_uses_the_pin_by_default_and_lets_callers_override_it(monkeypatch):
    seen = []

    def fake_fetch(repo_id, patterns, *, revision, cache_dir, local_files_only):
        seen.append(revision)
        raise RuntimeError("stop before loading a model")

    monkeypatch.setattr(model_module, "fetch", fake_fetch)
    for kwargs in ({}, {"revision": "main"}):
        try:
            Toxic.from_pretrained(**kwargs)
        except RuntimeError:
            pass
    assert seen == [Toxic.revision, "main"]


def test_a_subclass_with_its_own_repo_does_not_inherit_the_pin_of_its_parent():
    assert ToxicEn.repo_id != Toxic.repo_id and ToxicEn.revision == "main"
