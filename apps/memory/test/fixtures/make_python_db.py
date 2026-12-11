#!/usr/bin/env python3
"""Creates a populated memory.db with the real Python MemoryStore.

The Python port has been removed; this script is kept as the record of how test/fixtures/python/ was made
(memory.db, export.json, and startup-context.txt from `memory-mcp --memory-db memory.db --no-embeddings
--startup-context`). To run it again, check out apps/memory-mcp from commit 2126534 and use its environment.
The Bun tests open the recorded database and compare against the recorded output.

Usage: make_python_db.py <db-path> <expected-export-path>
"""
import json
import sys

from memory_mcp import MemoryStore


class FakeEmbedder:
    """Deterministic embedder: same unit vector for every text (memory stores unit-length rows)."""

    def __init__(self):
        self.started = False

    def start(self):
        self.started = True

    def embed(self, texts):
        import numpy as np

        return np.array([[1.0 / np.sqrt(3)] * 3 for _ in texts], dtype=np.float32)


class FakeClock:
    def __init__(self, t):
        self.t = t

    def __call__(self):
        return self.t


def main():
    db_path, expected_path = sys.argv[1], sys.argv[2]
    clock = FakeClock(1_770_000_000.0)
    store = MemoryStore(db_path, FakeEmbedder(), clock=clock, auto_sweep=True)

    # 1. a pinned core memory
    r = store.remember("Always save one fact per call", kind="core", scope="user",
                       pinned=True, importance=1.0, entities=["Ana"])
    pinned_id = r.memory.id

    # 2. a fact with source and entities
    r = store.remember("Ana lives in Berlin", kind="fact", scope="user",
                       entities=["Ana", "Berlin"], importance=0.8, confidence=0.9, source="user said so")
    fact_id = r.memory.id

    # 3. a superseded memory: update() must archive... actually must supersede
    old = store.remember("Ana lives in Munich", kind="fact", scope="user", entities=["Ana"])
    store.update(old.memory.id, action="supersede", text="Ana lives in Hamburg", by=None)
    superseded_id = old.memory.id

    # 4. a duplicate save: merged entities, no new row
    dup = store.remember("Ana lives in Hamburg", kind="fact", scope="user", entities=["Ana"])
    # 5. an episode with an explicit valid_from
    ep = store.remember("Shipped v2", kind="episode", scope="project:blog:abc", entities=[],
                        valid_from="2026-01-15")
    episode_id = ep.memory.id

    # 6. faded + archived: backdate the clock, then sweep via remember
    clock.t = 1_770_000_000.0 + 90 * 86400.0
    store.remember("stale fact", kind="fact", scope="user", importance=0.03)
    store.remember("trigger sweep", kind="fact", scope="user", importance=0.9)

    # 7. consolidation: two memories → one summary, sources archived, memory_sources linked
    store.remember("Ana likes coffee", kind="preference", scope="user", entities=["Ana"])
    store.remember("Ana likes tea", kind="preference", scope="user", entities=["Ana"])
    rows = store.db.execute(
        "SELECT m.id, m.text FROM memories m WHERE m.status = 'active' AND m.scope = 'user' AND m.kind = 'preference' ORDER BY m.id"
    ).fetchall()
    ids = [r["id"] for r in rows]
    store.commit_consolidation(ids, "Ana likes coffee and tea")

    # 8. entity rename/alias/merge
    store.add_alias("Ana", "Ana G.")
    store.rename_entity("Berlin", "Berlin-Friedrichshain")

    # 9. record last_sweep key (written during sweep)
    store.close()

    with open(expected_path, "w") as f:
        # export via a fresh store without embedder (exactly what Bun sees)
        fresh = MemoryStore(db_path, None)
        dump = fresh.export(include_history=True)
        json.dump(dump, f, ensure_ascii=False, indent=2)
        fresh.close()

    # print the key ids for the test to read from the export
    print(f"pinned={pinned_id} fact={fact_id} superseded={superseded_id} episode={episode_id}")


if __name__ == "__main__":
    main()
