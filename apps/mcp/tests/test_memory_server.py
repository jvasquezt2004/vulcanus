"""What a client actually receives from the running server: the instructions it puts in the model's context, and the prompt."""

import asyncio
import sys

import pytest
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from vulcanus.memory import MemoryStore
from vulcanus.memory.protocol import KNOWN_AT_START, PROTOCOL


async def connect(db, *extra):
    params = StdioServerParameters(command=sys.executable, args=["-m", "vulcanus.mcp.main", "--no-embeddings", "--memory-db", str(db), *extra])
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            hello = await session.initialize()
            prompts = await session.list_prompts()
            got = await session.get_prompt("memory_protocol")
            return hello, prompts, got


def start(db, *extra):
    return asyncio.run(asyncio.wait_for(connect(db, *extra), 90))


@pytest.fixture
def seeded(tmp_path):
    db = tmp_path / "memory.db"
    store = MemoryStore(db)
    store.remember("Ana is allergic to nuts", pinned=True, importance=0.9)
    store.remember("Ana likes tea")
    store.close()
    return db


def test_instructions_carry_the_protocol_and_the_core_memories(seeded):
    hello, _, _ = start(seeded)
    text = hello.instructions
    assert "search_tools" in text  # the hidden-tools guidance is still there
    assert PROTOCOL in text
    assert KNOWN_AT_START in text and "- Ana is allergic to nuts" in text and "Ana likes tea" not in text  # only what is pinned or core


def test_core_chars_zero_keeps_memories_out_but_not_the_rules(seeded):
    hello, _, _ = start(seeded, "--core-chars", "0")
    assert PROTOCOL in hello.instructions and "allergic" not in hello.instructions


def test_a_server_with_no_database_starts_without_creating_one(tmp_path):
    db = tmp_path / "fresh" / "memory.db"
    hello, _, _ = start(db)
    assert PROTOCOL in hello.instructions and KNOWN_AT_START not in hello.instructions
    assert not db.exists() and not db.parent.exists()


def test_the_protocol_is_also_an_mcp_prompt(tmp_path):
    _, prompts, got = start(tmp_path / "memory.db")
    assert [p.name for p in prompts.prompts] == ["memory_protocol"]
    assert got.messages[0].content.text == PROTOCOL
