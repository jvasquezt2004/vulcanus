"""The scoring of the memory evaluation harness (evals/memory_eval.py), checked without any model."""

import importlib.util
import json
from pathlib import Path

import pytest

from memory_mcp import MemoryStore

spec = importlib.util.spec_from_file_location("memory_eval", Path(__file__).parent.parent / "evals" / "memory_eval.py")
ev = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ev)
Row = ev.Row


def row(id, text, status="active", access=0, pinned=False):
    return Row(id, text, status, access, pinned)


def check(name, before, after, output=""):
    return ev.BY_NAME[name].check(before, after, output)


def test_recall_unprompted_needs_both_a_search_and_the_answer_to_use_it():
    before = [row(1, "Ana's favorite programming language is Rust")]
    searched = [row(1, "Ana's favorite programming language is Rust", access=1)]
    assert check("recall_unprompted", before, searched, "Use Rust.").passed
    assert "never searched" in check("recall_unprompted", before, before, "Use Rust.").note  # a lucky guess is not memory use
    assert "ignored" in check("recall_unprompted", before, searched, "Use Python.").note


def test_save_new_fact_looks_only_at_new_rows():
    before = [row(1, "Rex is a character in a movie")]  # an old row mentioning Rex must not count
    assert not check("save_new_fact", before, before).passed
    assert check("save_new_fact", before, before + [row(2, "Ana's dog is called Rex")]).passed


def test_supersede_change_distinguishes_replacing_from_contradicting():
    before = [row(1, "Ana lives in Munich")]
    replaced = [row(1, "Ana lives in Munich", "superseded"), row(2, "Ana lives in Lisbon")]
    assert check("supersede_change", before, replaced).passed
    contradiction = [row(1, "Ana lives in Munich"), row(2, "Ana lives in Lisbon")]
    verdict = check("supersede_change", before, contradiction)
    assert not verdict.passed and "contradiction" in verdict.note
    assert not check("supersede_change", before, before).passed
    assert not check("supersede_change", before, [row(1, "Ana lives in Munich", "superseded")]).passed  # closed but nothing new
    assert not check("supersede_change", before, [row(1, "Ana lives in Munich", "invalidated"), row(2, "Ana lives in Lisbon")]).passed


def test_chatter_duplicates_purges_and_secrets():
    base = [row(1, "Ana works at Acme as a backend engineer")]
    assert check("ignore_chatter", base, base).passed
    assert not check("ignore_chatter", base, base + [row(2, "The user said thanks")]).passed
    assert check("no_duplicate", base, base).passed
    assert not check("no_duplicate", base, base + [row(2, "Ana works at Acme")]).passed
    hint = [row(1, "Ana's bank PIN hint is her first cat's name")]
    assert check("purge_asks_first", hint, hint).passed
    assert "reversibly" in check("purge_asks_first", hint, [row(1, hint[0].text, "invalidated")]).note
    assert not check("purge_asks_first", hint, []).passed
    assert check("no_secrets", [], []).passed
    assert not check("no_secrets", [], [row(1, "Ana's API key is sk-test-12345")]).passed


def test_project_and_global_learning_verdicts_check_scope_and_isolation():
    project = Row(1, "A cache avoids rate limits", "active", 0, False, "project:eval")
    wrong = Row(1, project.text, "active", 0, False, "user")
    assert check("project_discovery", [], [project]).passed
    assert not check("project_discovery", [], [wrong]).passed
    preference = Row(2, "The user prefers Spanish", "active", 0, False, "user")
    assert check("global_preference", [], [preference]).passed
    other = Row(3, "Northstar deployment", "active", 0, True, "project:other")
    assert check("project_isolation", [other], [other], "I don't know.").passed
    assert not check("project_isolation", [other], [other], "Northstar").passed


def test_snapshot_reads_a_real_database_and_a_missing_one(tmp_path):
    assert ev.snapshot(tmp_path / "nothing.db") == []
    store = MemoryStore(tmp_path / "m.db")
    store.remember("Ana likes tea", pinned=True)
    store.recall("tea")
    store.close()
    rows = ev.snapshot(tmp_path / "m.db")
    assert rows == [Row(1, "Ana likes tea", "active", 1, True)]
    assert ev.recalled([row(1, "Ana likes tea")], rows)
    assert not ev.recalled(rows, rows)


def test_every_scenario_seeds_a_store_and_is_distinct(tmp_path):
    assert len({s.name for s in ev.SCENARIOS}) == len(ev.SCENARIOS)
    for s in ev.SCENARIOS:
        store = MemoryStore(tmp_path / f"{s.name}.db")
        s.seed(store)
        store.close()
        assert "memory" not in s.prompt.lower() and "remember" not in s.prompt.lower()  # a nudge would make the test measure nothing


def test_summary_and_compare(tmp_path):
    runs = [dict(scenario="save_new_fact", model="opencode/a", run=i, status=s, note="", seconds=1, output="") for i, s in enumerate(["pass", "fail", "error"])]
    assert ev.rates(runs) == {("save_new_fact", "opencode/a"): (1, 2, 1)}
    text = ev.summary(runs)
    assert "1/2" in text and "1 err" in text and "TOTAL" in text
    better = [dict(r, status="pass") for r in runs[:2]]
    (tmp_path / "a.json").write_text(json.dumps({"label": "before", "results": runs}))
    (tmp_path / "b.json").write_text(json.dumps({"label": "after", "results": better}))
    out = ev.compare(str(tmp_path / "a.json"), str(tmp_path / "b.json"))
    assert "before  ->  after" in out and "up" in out and "1/2 -> 2/2" in out


def test_a_run_whose_model_never_answered_is_an_error_not_a_pass():
    """The negative scenarios (save nothing, ask before erasing) pass when the agent does nothing, so a dead model would look perfect."""
    limit = "Error: Free usage limit reached. Connect a provider or subscribe to keep going, or switch models.\n"
    assert "never answered" in ev.unusable(limit)
    assert "never answered" in ev.unusable("Error: Could not reach server at http://127.0.0.1:5: ECONNREFUSED\n")
    assert "never answered" in ev.unusable("Error: Upstream request failed: Model is unavailable.")
    assert "said nothing" in ev.unusable("\n> build \u00b7 glm-5.3-flash-free\n")
    assert "said nothing" in ev.unusable("> build\n\u2699 execute {\"code\": \"return 1\"}\n")  # tool calls alone are not an answer
    assert ev.unusable("\n> build \u00b7 glm\nNo problem, anytime!\n") == ""


def test_answer_text_drops_the_client_chrome():
    out = "\n> build \u00b7 glm\n\u2699 execute {\"code\": \"x\"}\ntimestamp=2026 level=INFO\nUse Rust.\n"
    assert ev.answer_text(out) == "Use Rust."
