#!/usr/bin/env python3
"""Prints core_block for two Memory objects (fixed fields), for byte-parity testing."""
from memory_mcp.store import Memory
import json
from memory_mcp.protocol import core_block

m = [
    Memory(
        id=1, text="Ana lives in Berlin", kind="fact", scope="user",
        importance=0.8, confidence=0.9, pinned=True, status="active",
        valid_from=1_770_000_000.0, valid_to=None, recorded_at=1_770_000_000.0,
        superseded_by=None, source="user said so", access_count=3,
        last_accessed=1_770_000_100.0, entities=["Ana", "Berlin"],
    ),
    Memory(
        id=2, text="Otto likes sourdough bread with lots of extra tokens that should be truncated to fit the one-line limit", kind="preference",
        scope="project:blog:abc", importance=0.5, confidence=1.0, pinned=False, status="active",
        valid_from=1_770_000_000.0, valid_to=None, recorded_at=1_770_000_000.0,
        superseded_by=None, source=None, access_count=0, last_accessed=None, entities=["Otto"],
    ),
]
print(json.dumps(core_block(m, 240)))
print(json.dumps(core_block(m, 200)))
print(json.dumps(core_block(m, 1000)))
print(json.dumps(core_block([], 240)))
print(json.dumps(core_block(m, 0)))
