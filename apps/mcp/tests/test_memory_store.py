import re
import zlib

import numpy as np
import pytest

from vulcanus.memory import MemoryStore, MemoryStoreError

DAY = 86400.0


class StubEmbedder:
    """Bag-of-words hashing: texts that share words are close, unrelated texts are not. Offline and deterministic."""

    def start(self):
        pass

    def embed(self, texts):
        out = np.zeros((len(texts), 64), dtype=np.float32)
        for i, text in enumerate(texts):
            for word in re.findall(r"\w+", text.lower()):
                out[i, zlib.crc32(word.encode()) % 64] += 1
        norms = np.linalg.norm(out, axis=1, keepdims=True)
        return out / np.where(norms == 0, 1, norms)


class Clock:
    def __init__(self):
        self.now = 1_800_000_000.0

    def __call__(self):
        return self.now

    def advance(self, days):
        self.now += days * DAY


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def store(tmp_path, clock):
    return MemoryStore(tmp_path / "memory.db", embedder=None, clock=clock)


@pytest.fixture
def vstore(tmp_path, clock):
    return MemoryStore(tmp_path / "vmemory.db", embedder=StubEmbedder(), clock=clock)


def texts(hits):
    return [h.memory.text for h in hits]


# --- save & recover ---------------------------------------------------------------------------------------------------------------------------------


def test_remember_then_recall_by_keyword(store):
    store.remember("Ana lives in Berlin", entities=["Ana", "Berlin"])
    store.remember("The deploy script is run with make ship")
    assert texts(store.recall("where does Ana live Berlin")) == ["Ana lives in Berlin"]
    assert texts(store.recall("deploy")) == ["The deploy script is run with make ship"]
    assert store.recall("something unrelated entirely") == []


def test_exact_duplicate_is_not_stored_twice_but_merges_entities(store):
    first = store.remember("Ana likes tea", entities=["Ana"])
    again = store.remember("  ana LIKES   tea ", entities=["Tea"])
    assert first.created and not again.created
    assert again.memory.id == first.memory.id
    assert sorted(again.memory.entities) == ["Ana", "Tea"]
    assert len(store.recall("tea")) == 1


def test_remember_reports_similar_memories_so_the_agent_can_update(store):
    store.remember("Ana lives in Berlin")
    result = store.remember("Ana lives in Munich")
    assert result.created
    assert [s.memory.text for s in result.similar] == ["Ana lives in Berlin"]


def test_remember_reports_similar_with_embeddings_too(vstore):
    vstore.remember("The user prefers dark mode in every editor")
    vstore.remember("Completely different note about gardening tomatoes")
    result = vstore.remember("The user prefers dark mode in editors")
    assert [s.memory.text for s in result.similar] == ["The user prefers dark mode in every editor"]


def test_recall_with_embeddings_and_without_a_query(vstore):
    vstore.remember("Ana lives in Berlin", pinned=True, importance=0.9)
    vstore.remember("Tomatoes need sun and water", importance=0.2)
    assert texts(vstore.recall("Berlin resident Ana"))[0] == "Ana lives in Berlin"
    no_query = vstore.recall()
    assert texts(no_query)[0] == "Ana lives in Berlin"  # pinned first
    assert len(no_query) == 2


def test_recall_filters_by_scope_kind_and_entity(store):
    store.remember("Ana likes tea", scope="user", entities=["Ana"])
    store.remember("Ana owns the repo", scope="project:vulcanus", kind="fact", entities=["Ana"])
    store.remember("Standup was long", scope="user", kind="episode")
    assert texts(store.recall("Ana", scope="project:vulcanus")) == ["Ana owns the repo"]
    assert texts(store.recall("standup", kind="episode")) == ["Standup was long"]
    assert sorted(texts(store.recall(entity="ana"))) == ["Ana likes tea", "Ana owns the repo"]


def test_recall_survives_fts_syntax_in_the_query(store):
    store.remember("We use a co-op model NOT a fork")
    assert texts(store.recall('co-op "NOT" (fork) AND* OR')) == ["We use a co-op model NOT a fork"]
    assert store.recall("!!! ???") == []


def test_recall_counts_accesses(store):
    memory = store.remember("Ana likes tea").memory
    store.recall("tea")
    store.recall("tea")
    assert store.get(memory.id).access_count == 2


def test_graph_expansion_brings_linked_memories(store):
    store.remember("Ana works at Acme", entities=["Ana", "Acme"])
    store.remember("Ana has a dentist appointment on Friday", entities=["Ana"])
    store.remember("Gardening needs water")
    direct = store.recall("Acme", hops=0)
    assert texts(direct) == ["Ana works at Acme"]
    expanded = store.recall("Acme", hops=1)
    assert texts(expanded) == ["Ana works at Acme", "Ana has a dentist appointment on Friday"]
    assert expanded[0].via is None and expanded[1].via == "Ana"


# --- modify: temporal validity ----------------------------------------------------------------------------------------------------------------------


def test_supersede_keeps_history_and_hides_the_old_fact(store, clock):
    old = store.remember("Ana lives in Berlin", entities=["Ana"], importance=0.8, pinned=True).memory
    clock.advance(30)
    updated = store.update(old.id, text="Ana lives in Munich")
    assert updated.memory.id != old.id and updated.previous.id == old.id
    assert updated.memory.entities == ["Ana"] and updated.memory.importance == 0.8 and updated.memory.pinned
    assert not store.get(old.id).pinned
    assert texts(store.recall("Ana lives")) == ["Ana lives in Munich"]
    history = store.recall("Ana lives", include_history=True)
    assert sorted(texts(history)) == ["Ana lives in Berlin", "Ana lives in Munich"]
    previous = store.get(old.id)
    assert previous.status == "superseded" and previous.superseded_by == updated.memory.id and previous.valid_to == clock.now


def test_supersede_by_an_existing_memory_closes_the_old_one_without_a_duplicate(store, clock):
    old = store.remember("Ana lives in Berlin").memory
    clock.advance(10)
    new = store.remember("Ana lives in Munich").memory
    updated = store.update(old.id, by=new.id)
    assert updated.memory.id == new.id and updated.previous.id == old.id
    assert store.get(old.id).status == "superseded" and store.get(old.id).superseded_by == new.id
    assert texts(store.recall("Ana lives")) == ["Ana lives in Munich"]
    with pytest.raises(MemoryStoreError, match="itself"):
        store.update(new.id, by=new.id)
    with pytest.raises(MemoryStoreError, match="active"):
        store.update(new.id, by=old.id)


def test_as_of_answers_what_was_true_at_a_past_date(store, clock):
    old = store.remember("Ana lives in Berlin").memory
    t_old = clock.now
    clock.advance(30)
    store.update(old.id, text="Ana lives in Munich")
    clock.advance(30)
    assert texts(store.recall("Ana lives", as_of=t_old + 10 * DAY)) == ["Ana lives in Berlin"]
    assert texts(store.recall("Ana lives", as_of=t_old + 40 * DAY)) == ["Ana lives in Munich"]
    assert store.recall("Ana lives", as_of=t_old - DAY) == []


def test_edit_changes_the_memory_in_place_and_reindexes(store):
    memory = store.remember("Ana lives in Berlni", entities=["Ana"]).memory
    edited = store.update(memory.id, action="edit", text="Ana lives in Berlin", importance=0.9, entities=["Ana", "Berlin"])
    assert edited.memory.id == memory.id and edited.previous is None
    assert edited.memory.importance == 0.9 and edited.memory.entities == ["Ana", "Berlin"]
    assert store.recall("Berlni") == []
    assert texts(store.recall("Berlin")) == ["Ana lives in Berlin"]


def test_supersede_needs_new_text_and_an_active_memory(store):
    memory = store.remember("Ana likes tea").memory
    with pytest.raises(MemoryStoreError, match="text"):
        store.update(memory.id, action="supersede")
    store.forget(ids=[memory.id])
    with pytest.raises(MemoryStoreError, match="active"):
        store.update(memory.id, text="Ana likes coffee")
    with pytest.raises(MemoryStoreError, match="not found"):
        store.update(999, text="x")


def test_restore_brings_back_an_invalidated_memory(store):
    memory = store.remember("Ana likes tea").memory
    store.forget(ids=[memory.id])
    assert store.recall("tea") == []
    restored = store.update(memory.id, action="restore")
    assert restored.memory.status == "active" and restored.memory.valid_to is None
    assert texts(store.recall("tea")) == ["Ana likes tea"]


def test_a_superseded_memory_cannot_be_restored(store):
    memory = store.remember("Ana likes tea").memory
    store.update(memory.id, text="Ana likes coffee")
    with pytest.raises(MemoryStoreError, match="superseded"):
        store.update(memory.id, action="restore")


# --- forget -----------------------------------------------------------------------------------------------------------------------------------------


def test_invalidate_by_id_is_immediate_and_reversible(store):
    memory = store.remember("Ana likes tea").memory
    result = store.forget(ids=[memory.id])
    assert result.applied and not result.needs_confirmation
    assert store.recall("tea") == []
    assert texts(store.recall("tea", include_history=True)) == ["Ana likes tea"]
    assert store.get(memory.id).status == "invalidated"


def test_forget_by_query_previews_until_confirmed(store):
    store.remember("Ana likes tea")
    store.remember("Gardening needs water")
    preview = store.forget(query="tea")
    assert not preview.applied and preview.needs_confirmation and [m.text for m in preview.memories] == ["Ana likes tea"]
    assert texts(store.recall("tea")) == ["Ana likes tea"]
    done = store.forget(query="tea", confirm=True)
    assert done.applied and store.recall("tea") == []
    assert texts(store.recall("gardening")) == ["Gardening needs water"]


def test_purge_requires_confirmation_and_erases_everything(store):
    a = store.remember("Ana secret password hunter2", entities=["Ana", "Vault"]).memory
    store.remember("Other note about Ana", entities=["Ana"])
    preview = store.forget(ids=[a.id], mode="purge")
    assert preview.needs_confirmation and not preview.applied and store.get(a.id) is not None
    done = store.forget(ids=[a.id], mode="purge", confirm=True)
    assert done.applied
    assert store.get(a.id) is None
    assert store.recall("hunter2", include_history=True) == []
    overview = store.explore()
    assert "Vault" not in [e["name"] for e in overview["top_entities"]]  # orphan entity gone, shared one stays
    assert "Ana" in [e["name"] for e in overview["top_entities"]]


def test_purge_removes_history_pointers_cleanly(store):
    old = store.remember("Ana lives in Berlin").memory
    new = store.update(old.id, text="Ana lives in Munich").memory
    store.forget(ids=[new.id], mode="purge", confirm=True)
    assert store.get(new.id) is None
    assert store.get(old.id).superseded_by is None


def test_forget_reports_unknown_ids(store):
    result = store.forget(ids=[41, 42])
    assert result.missing == [41, 42] and result.memories == []


def test_forget_needs_a_target(store):
    with pytest.raises(MemoryStoreError):
        store.forget()
    with pytest.raises(MemoryStoreError):
        store.forget(ids=[1], query="x")


def test_sweep_archives_what_decayed_and_spares_pinned_and_used_memories(store, clock):
    stale = store.remember("Old trivia nobody asked about", importance=0.3).memory
    pinned = store.remember("Ana is allergic to nuts", importance=0.3, pinned=True).memory
    used = store.remember("Frequently needed deploy command", importance=0.3).memory
    for _ in range(5):
        clock.advance(40)
        store.recall("deploy command")
    preview = store.forget(mode="sweep")
    assert sorted(m.id for m in preview.memories) == [stale.id] and not preview.applied
    assert store.get(stale.id).status == "active"
    done = store.forget(mode="sweep", confirm=True)
    assert done.applied
    assert store.get(stale.id).status == "archived"
    assert store.get(pinned.id).status == "active" and store.get(used.id).status == "active"
    assert store.recall("trivia") == []
    assert texts(store.recall("trivia", include_history=True)) == ["Old trivia nobody asked about"]


# --- compress ---------------------------------------------------------------------------------------------------------------------------------------


def test_propose_groups_near_duplicates(vstore):
    a = vstore.remember("The build runs with uv run pytest every morning").memory
    b = vstore.remember("The build runs with uv run pytest every night").memory
    vstore.remember("Tomatoes need sun and water")
    clusters = vstore.propose_consolidation()
    assert len(clusters) == 1
    assert sorted(m.id for m in clusters[0].memories) == [a.id, b.id]


def test_propose_groups_by_entity(store):
    for text in ("Standup monday", "Standup tuesday notes", "Retro friday"):
        store.remember(text, kind="episode", entities=["Team"])
    store.remember("Unrelated", entities=["Solo"])
    clusters = store.propose_consolidation(group_by="entity", min_size=3)
    assert len(clusters) == 1 and clusters[0].entities == ["Team"] and len(clusters[0].memories) == 3


def test_commit_creates_a_summary_with_provenance_and_archives_sources(store):
    a = store.remember("Standup monday: shipped login", kind="episode", entities=["Team"], importance=0.4).memory
    b = store.remember("Standup tuesday: fixed bug", kind="episode", entities=["Team", "Bugs"], importance=0.6).memory
    summary = store.commit_consolidation([a.id, b.id], "Team standups: login shipped, a bug fixed")
    assert summary.kind == "summary" and summary.status == "active"
    assert summary.importance == 0.6 and sorted(summary.entities) == ["Bugs", "Team"]
    assert store.get(a.id).status == "archived" and store.get(b.id).status == "archived"
    assert texts(store.recall("standups")) == ["Team standups: login shipped, a bug fixed"]
    assert sorted(m.id for m in store.sources_of(summary.id)) == [a.id, b.id]


def test_commit_validates_its_sources(store):
    a = store.remember("one").memory
    b = store.remember("two", scope="project:x").memory
    with pytest.raises(MemoryStoreError, match="at least two"):
        store.commit_consolidation([a.id], "s")
    with pytest.raises(MemoryStoreError, match="scope"):
        store.commit_consolidation([a.id, b.id], "s")
    with pytest.raises(MemoryStoreError, match="not found"):
        store.commit_consolidation([a.id, 99], "s")
    store.forget(ids=[a.id])
    c = store.remember("three").memory
    with pytest.raises(MemoryStoreError, match="active"):
        store.commit_consolidation([a.id, c.id], "s")


# --- explore & misc ---------------------------------------------------------------------------------------------------------------------------------


def test_explore_overview_and_entity_view(store):
    store.remember("Ana works at Acme", entities=["Ana", "Acme"])
    old = store.remember("Ana lives in Berlin", entities=["Ana"]).memory
    store.update(old.id, text="Ana lives in Munich")
    overview = store.explore()
    assert overview["counts"]["status"] == {"active": 2, "superseded": 1}
    assert overview["top_entities"][0] == {"name": "Ana", "memories": 2}
    view = store.explore("ana")
    assert view["entity"] == "Ana"
    assert sorted(m.text for m in view["memories"]) == ["Ana lives in Munich", "Ana works at Acme"]
    assert view["related"] == [{"name": "Acme", "shared": 1, "depth": 1}]
    timeline = store.explore("Ana", include_history=True)["memories"]
    assert len(timeline) == 3 and timeline[0].valid_from <= timeline[-1].valid_from
    assert store.explore("Nobody") is None


def test_data_persists_across_connections(tmp_path, clock):
    path = tmp_path / "persist.db"
    MemoryStore(path, clock=clock).remember("Ana likes tea", entities=["Ana"])
    reopened = MemoryStore(path, clock=clock)
    assert texts(reopened.recall("tea")) == ["Ana likes tea"]
    assert reopened.recall("tea")[0].memory.entities == ["Ana"]


def test_embeddings_are_backfilled_when_the_model_becomes_ready(tmp_path, clock):
    class Late(StubEmbedder):
        ready = False

        def embed(self, texts):
            return super().embed(texts) if self.ready else None

    late = Late()
    store = MemoryStore(tmp_path / "late.db", embedder=late, clock=clock)
    store.remember("Ana lives in Berlin")
    assert store.pending_embeddings() == 1
    late.ready = True
    store.recall("Berlin")
    assert store.pending_embeddings() == 0


def test_validation(store):
    with pytest.raises(MemoryStoreError):
        store.remember("   ")
    with pytest.raises(MemoryStoreError):
        store.remember("x", importance=1.5)
    with pytest.raises(MemoryStoreError):
        store.remember("x", kind="gossip")
    with pytest.raises(MemoryStoreError, match="ISO"):
        store.recall("x", as_of="last tuesday")


# --- entity aliases ---------------------------------------------------------------------------------------------------------------------------------


def test_an_alias_makes_two_names_one_entity(store):
    store.remember("Ana likes tea", entities=["Ana"])
    store.add_alias("Ana", "Ana G.")
    store.remember("Ana G. plays chess", entities=["ana g."])  # the alias links to the same entity, not a new one
    assert store.explore()["entities"] == 1
    assert sorted(m.text for m in store.explore("Ana G.")["memories"]) == ["Ana G. plays chess", "Ana likes tea"]
    assert sorted(texts(store.recall(entity="ana g."))) == ["Ana G. plays chess", "Ana likes tea"]
    assert store.explore("Ana")["aliases"] == ["Ana G."]


def test_an_alias_cannot_steal_another_entitys_name(store):
    store.remember("Ana likes tea", entities=["Ana"])
    store.remember("Bob likes tea", entities=["Bob"])
    with pytest.raises(MemoryStoreError, match="merge"):
        store.add_alias("Ana", "Bob")
    with pytest.raises(MemoryStoreError, match="not found"):
        store.add_alias("Nobody", "X")
    store.add_alias("Ana", "ANA")  # its own name: nothing to add, nothing broken
    assert store.explore("Ana")["aliases"] == []


def test_rename_keeps_the_old_name_working(store):
    store.remember("Ana likes tea", entities=["Ana"])
    store.rename_entity("Ana", "Ana García")
    assert store.recall("tea")[0].memory.entities == ["Ana García"]
    assert store.explore("Ana")["entity"] == "Ana García"  # the old name is now an alias
    assert store.explore("Ana García")["aliases"] == ["Ana"]
    store.remember("Bob", entities=["Bob"])
    with pytest.raises(MemoryStoreError, match="merge"):
        store.rename_entity("Ana García", "Bob")


def test_merge_moves_memories_and_names_into_one_entity(store):
    store.remember("Ana likes tea", entities=["Ana"])
    store.remember("Anna plays chess", entities=["Anna"])
    both = store.remember("Ana and Anna are the same person", entities=["Ana", "Anna"]).memory
    merged = store.merge_entities("Anna", into="Ana")
    assert merged["entity"] == "Ana" and merged["aliases"] == ["Anna"] and merged["memories"] == 3
    assert store.explore()["entities"] == 1
    assert store.get(both.id).entities == ["Ana"]  # linked once, not twice
    assert len(store.explore("anna")["memories"]) == 3
    with pytest.raises(MemoryStoreError, match="itself"):
        store.merge_entities("Ana", into="anna")
    with pytest.raises(MemoryStoreError, match="not found"):
        store.merge_entities("Nobody", into="Ana")


# --- automatic decay & export -----------------------------------------------------------------------------------------------------------------------


def test_auto_sweep_archives_faded_memories_once_a_day_and_never_purges(tmp_path, clock):
    store = MemoryStore(tmp_path / "auto.db", clock=clock, auto_sweep=True)
    stale = store.remember("Old trivia nobody asked about", importance=0.3).memory
    pinned = store.remember("Ana is allergic to nuts", importance=0.3, pinned=True).memory
    clock.advance(200)
    assert store.get(stale.id).status == "active"  # nothing runs on its own, only inside calls
    store.recall("anything at all")
    assert store.get(stale.id).status == "archived" and store.get(pinned.id).status == "active"
    assert texts(store.recall("trivia", include_history=True)) == ["Old trivia nobody asked about"]  # still there, just archived
    worthless = store.remember("Worthless note", importance=0.0).memory  # faded from the start, but the sweep already ran today
    clock.advance(0.5)
    store.recall("note")
    assert store.get(worthless.id).status == "active"
    clock.advance(0.6)  # a day after the last sweep it is due again
    store.recall("note")
    assert store.get(worthless.id).status == "archived"


def test_auto_sweep_is_off_by_default(store, clock):
    stale = store.remember("Old trivia", importance=0.3).memory
    clock.advance(500)
    store.recall("whatever")
    assert store.get(stale.id).status == "active"


def test_overview_counts_what_has_faded(store, clock):
    store.remember("Old trivia", importance=0.3)
    store.remember("Pinned", importance=0.3, pinned=True)
    assert store.explore()["faded"] == 0
    clock.advance(200)
    assert store.explore()["faded"] == 1


def test_export_has_everything_including_history_and_aliases(store, tmp_path):
    a = store.remember("Standup monday", kind="episode", entities=["Team"]).memory
    b = store.remember("Standup tuesday", kind="episode", entities=["Team"]).memory
    summary = store.commit_consolidation([a.id, b.id], "Team standups")
    old = store.remember("Ana lives in Berlin", entities=["Ana"]).memory
    store.update(old.id, text="Ana lives in Munich")
    store.add_alias("Ana", "Ana G.")
    data = store.export()
    assert data["version"] == 1 and {m["status"] for m in data["memories"]} == {"active", "archived", "superseded"}
    assert {"name": "Ana", "aliases": ["Ana G."], "memories": [old.id, old.id + 1]} in data["entities"]
    assert data["sources"] == [{"summary": summary.id, "source": a.id}, {"summary": summary.id, "source": b.id}]
    assert all("embedding" not in m for m in data["memories"])
    assert {m["status"] for m in store.export(include_history=False)["memories"]} == {"active"}

    path = tmp_path / "out" / "backup.json"
    assert store.export_to_file(path) == len(data["memories"])
    assert (path.stat().st_mode & 0o777) == 0o600  # it holds personal data
    with pytest.raises(MemoryStoreError, match="exists"):
        store.export_to_file(path)
