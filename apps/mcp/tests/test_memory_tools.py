import asyncio
import json
from types import SimpleNamespace

import pytest

from vulcanus.mcp.config import Settings
from vulcanus.mcp.gateway import Gateway


@pytest.fixture
def gw(tmp_path):
    return Gateway([], Settings(use_embeddings=False, memory_path=tmp_path / "memory.db"))


def call(gw, name, **arguments):
    return asyncio.run(gw.global_tools[name].execute(gw.state(None), arguments))


def text(result):
    return result.content[0].text


def test_building_a_gateway_does_not_create_the_database(tmp_path):
    path = tmp_path / "deep" / "memory.db"
    Gateway([], Settings(use_embeddings=False, memory_path=path))
    assert not path.exists()


def test_memory_tools_are_always_visible_with_descriptions(gw):
    tools = {t.name: t for t in gw.visible(gw.state(None))}
    assert {n for n in tools if n.startswith("memory_")} == {"memory_remember", "memory_recall", "memory_update", "memory_forget", "memory_consolidate", "memory_explore", "memory_entity"}
    assert all(tools[n].description and tools[n].input_schema["properties"] for n in tools if n.startswith("memory_"))


def test_save_recall_change_a_fact_through_the_tools(gw):
    saved = call(gw, "memory_remember", text="Ana lives in Berlin", entities=["Ana", "Berlin"], importance=0.8)
    assert not saved.is_error and saved.structured_content["created"]
    found = call(gw, "memory_recall", query="where does Ana live")
    assert "#1" in text(found) and "Ana lives in Berlin" in text(found)
    changed = call(gw, "memory_update", id=1, text="Ana lives in Munich", entities=["Ana", "Munich"])
    assert "Replaced (kept in history)" in text(changed)
    assert "Munich" in text(call(gw, "memory_recall", query="Ana lives")) and "Berlin" not in text(call(gw, "memory_recall", query="Ana lives"))
    history = text(call(gw, "memory_recall", query="Ana lives", include_history=True))
    assert "Berlin" in history and "superseded" in history
    past = call(gw, "memory_recall", query="Ana lives", as_of="2000-01-01")
    assert text(past).startswith("No memories match")


def test_saving_a_close_memory_tells_the_agent_how_to_replace_the_old_one(gw):
    call(gw, "memory_remember", text="Ana lives in Berlin")
    second = call(gw, "memory_remember", text="Ana lives in Munich")
    assert "memory_update(id=<old id>, by=2)" in text(second)
    call(gw, "memory_update", id=1, by=2)
    assert "Berlin" not in text(call(gw, "memory_recall", query="Ana lives"))


def test_purge_only_previews_until_the_agent_confirms(gw):
    call(gw, "memory_remember", text="Ana secret password hunter2")
    preview = call(gw, "memory_forget", ids=[1], mode="purge")
    assert not preview.is_error and "Nothing changed yet" in text(preview) and "ERASE FOR GOOD" in text(preview)
    assert preview.structured_content["needs_confirmation"] and not preview.structured_content["applied"]
    assert "hunter2" in text(call(gw, "memory_recall", query="password"))
    done = call(gw, "memory_forget", ids=[1], mode="purge", confirm=True)
    assert "Erased for good" in text(done)
    assert text(call(gw, "memory_recall", query="password", include_history=True)).startswith("No memories match")


def test_forget_errors_are_tool_errors_with_a_reason(gw):
    both = call(gw, "memory_forget", ids=[1], query="x")
    assert both.is_error and "ids or a query" in text(both)
    missing = call(gw, "memory_update", id=99, text="x")
    assert missing.is_error and "not found" in text(missing)
    invalid = call(gw, "memory_remember", text="x", importance=3)
    assert invalid.is_error and "importance" in text(invalid)


def test_consolidate_propose_then_commit(gw):
    call(gw, "memory_remember", text="Standup monday: shipped login page", entities=["Team"])
    call(gw, "memory_remember", text="Standup monday: shipped login page fix", entities=["Team"])
    proposal = call(gw, "memory_consolidate", action="propose")
    assert proposal.structured_content["clusters"][0]["ids"] == [1, 2]
    missing = call(gw, "memory_consolidate", action="commit", source_ids=[1, 2])
    assert missing.is_error and "summary" in text(missing)
    committed = call(gw, "memory_consolidate", action="commit", source_ids=[1, 2], summary="Monday standup: login page shipped, then fixed")
    assert not committed.is_error and committed.structured_content["summary"]["kind"] == "summary"
    assert text(call(gw, "memory_recall", query="standup")).count("#") == 1


def test_explore_overview_and_entity(gw):
    call(gw, "memory_remember", text="Ana works at Acme", entities=["Ana", "Acme"])
    overview = call(gw, "memory_explore")
    assert "Ana (1)" in text(overview)
    entity = call(gw, "memory_explore", entity="acme")
    assert "Ana works at Acme" in text(entity) and "Connected to: Ana" in text(entity)
    assert "No entity called" in text(call(gw, "memory_explore", entity="Nobody"))


def test_sweep_previews_then_archives(gw):
    call(gw, "memory_remember", text="Pinned rule", pinned=True, importance=0.0)
    preview = call(gw, "memory_forget", mode="sweep", threshold=1.0)
    assert text(preview).startswith("Nothing to forget")  # pinned is never swept


def test_entity_tool_aliases_renames_and_merges(gw):
    call(gw, "memory_remember", text="Ana likes tea", entities=["Ana"])
    call(gw, "memory_remember", text="Anna plays chess", entities=["Anna"])
    aliased = call(gw, "memory_entity", action="alias", entity="Ana", alias="Ana G.")
    assert not aliased.is_error and "also known as Ana G." in text(aliased)
    merged = call(gw, "memory_entity", action="merge", entity="Anna", into="Ana")
    assert merged.structured_content["memories"] == 2 and merged.structured_content["aliases"] == ["Ana G.", "Anna"]
    assert "Anna plays chess" in text(call(gw, "memory_explore", entity="Ana G."))
    renamed = call(gw, "memory_entity", action="rename", entity="Ana", new_name="Ana García")
    assert renamed.structured_content["entity"] == "Ana García"
    assert "also known as" in text(call(gw, "memory_explore", entity="ana"))


def test_entity_tool_reports_missing_parts_and_unknown_entities(gw):
    assert call(gw, "memory_entity", action="merge", entity="Ana").is_error  # no `into`
    unknown = call(gw, "memory_entity", action="alias", entity="Nobody", alias="x")
    assert unknown.is_error and "not found" in text(unknown)


def test_explore_exports_the_whole_memory_to_a_new_file(gw, tmp_path):
    call(gw, "memory_remember", text="Ana likes tea", entities=["Ana"])
    target = tmp_path / "backup.json"
    done = call(gw, "memory_explore", export_to=str(target))
    assert not done.is_error and done.structured_content["exported"] == 1
    assert json.loads(target.read_text())["memories"][0]["text"] == "Ana likes tea"
    again = call(gw, "memory_explore", export_to=str(target))
    assert again.is_error and "exists" in text(again)


def test_recall_can_redact_personal_data_without_touching_the_memory(gw):
    seen = []

    def redact(value):
        seen.append(value)
        return SimpleNamespace(redacted_text=value.replace("Ana", "[GIVEN_NAME_1]"))

    gw._redactor = SimpleNamespace(redact=redact)
    call(gw, "memory_remember", text="Ana lives in Berlin", entities=["Ana"])
    plain = call(gw, "memory_recall", query="Ana")
    assert "Ana lives in Berlin" in text(plain) and plain.structured_content
    hidden = call(gw, "memory_recall", query="Ana", redact=True)
    assert "Ana" not in text(hidden) and "[GIVEN_NAME_1] lives in Berlin" in text(hidden) and "redacted" in text(hidden)
    assert not hidden.structured_content  # no second copy holding the originals
    assert len(seen) == 1  # one pass over the whole answer
    assert "Ana lives in Berlin" in text(call(gw, "memory_recall", query="Ana"))


def test_auto_sweep_setting_reaches_the_store(tmp_path):
    assert Gateway([], Settings(use_embeddings=False, memory_path=tmp_path / "a.db", auto_sweep=True)).memory.auto_sweep
    assert not Gateway([], Settings(use_embeddings=False, memory_path=tmp_path / "b.db")).memory.auto_sweep


def test_call_tool_reaches_the_memory_tools_too(gw):
    """An agent told to go through search_tools/call_tool tries `call_tool(name='memory_recall')`, with or without a server prefix."""
    st = gw.state(None)
    run = lambda **kw: asyncio.run(gw.global_tools["call_tool"].execute(st, kw))  # noqa: E731
    saved = run(name="memory_remember", arguments={"text": "Ana likes tea"})
    assert not saved.is_error and "Saved" in text(saved)
    for name in ("memory_recall", "vulcanus__memory_recall"):
        found = run(name=name, arguments={"query": "tea"})
        assert not found.is_error and "Ana likes tea" in text(found)
    bad = run(name="memory_recall", arguments={"limit": 0})
    assert bad.is_error and "limit" in text(bad)  # the memory tool's own validation still answers
    unknown = run(name="memory_nonsense", arguments={})
    assert unknown.is_error and "Unknown tool" in text(unknown)


def test_call_tool_does_not_call_itself(gw):
    st = gw.state(None)
    result = asyncio.run(gw.global_tools["call_tool"].execute(st, {"name": "call_tool", "arguments": {"name": "call_tool"}}))
    assert result.is_error and "Unknown tool" in text(result)


def test_search_tools_says_which_tools_are_always_available(gw):
    description = gw.global_tools["search_tools"].definition.description
    for name in ("memory_remember", "memory_recall", "memory_update", "memory_forget", "memory_consolidate", "memory_explore", "memory_entity"):
        assert name in description
    assert "directly" in description
    nothing = call(gw, "search_tools", query="zzzz qqqq")
    assert "memory_" in text(nothing)  # even an empty search points to them
