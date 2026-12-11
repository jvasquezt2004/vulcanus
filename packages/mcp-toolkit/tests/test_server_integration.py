"""Exercise a real toolkit server as an MCP client: its hidden tools, search, the legacy window, and the catalog that
a gateway in front of it (vulcanus-gateway) reads."""

import asyncio
import json
import sys
from pathlib import Path

import pytest
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.client.subscriptions import listen


TOOLKIT_SERVER = '''
from pydantic import BaseModel
from mcp_toolkit import Tool, run_server

class Args(BaseModel):
    value: int

class Result(BaseModel):
    answer: int
    source: str

def calculator(word: str, how, label: str):
    class Calculator(Tool[Args, Result]):
        name = f"{word}_calculate"
        description = f"Arithmetic calculation for a number ({word})"

        def run(self, args: Args) -> Result:
            return Result(answer=how(args.value), source=label)
    return Calculator()

run_server("kit", [
    calculator("alpha", lambda v: v + 7, "plus"),
    calculator("beta", lambda v: v + 7, "plus"),
    calculator("gamma", lambda v: v * 5, "times"),
])
'''

NAMES = {"kit__alpha_calculate", "kit__beta_calculate", "kit__gamma_calculate"}
ANSWERS = {"kit__alpha_calculate": (11, "plus"), "kit__beta_calculate": (11, "plus"), "kit__gamma_calculate": (20, "times")}


def _server(tmp_path: Path, *args: str) -> StdioServerParameters:
    script = tmp_path / "kit.py"
    script.write_text(TOOLKIT_SERVER, encoding="utf-8")
    return StdioServerParameters(command=sys.executable, args=[str(script), "--no-embeddings", *args])


def _text(result) -> str:
    return "\n".join(part.text for part in result.content if part.type == "text")


@pytest.mark.parametrize("mode", ["dynamic", "proxy"])
def test_server_searches_and_calls_its_tools(tmp_path, mode):
    changed = asyncio.Event()

    async def on_message(message):
        if getattr(message, "method", None) == "notifications/tools/list_changed":
            changed.set()

    async def exercise():
        async with stdio_client(_server(tmp_path, "--mode", mode, "--top-k", "10")) as (read, write):
            async with ClientSession(read, write, message_handler=on_message) as client:
                await client.initialize()
                assert {t.name for t in (await client.list_tools()).tools} == {"search_tools", "call_tool"}
                # The catalog carries every routable tool with its original schemas, for a gateway in front.
                resource = await client.read_resource("mcp-toolkit://catalog")
                catalog = {tool["name"]: tool for tool in json.loads(resource.contents[0].text)}
                assert set(catalog) == NAMES
                assert "value" in catalog["kit__alpha_calculate"]["inputSchema"]["properties"]
                assert "answer" in catalog["kit__alpha_calculate"]["outputSchema"]["properties"]

                found = await client.call_tool("search_tools", {"query": "arithmetic calculation number", "max_results": 10})
                if mode == "dynamic":
                    await asyncio.wait_for(changed.wait(), timeout=5)
                assert not found.is_error
                assert all(name in _text(found) for name in NAMES)
                visible = {t.name for t in (await client.list_tools()).tools}
                assert visible == ({"search_tools", "call_tool"} | NAMES if mode == "dynamic" else {"search_tools", "call_tool"})
                for name, (answer, source) in ANSWERS.items():
                    result = await client.call_tool("call_tool", {"name": name, "arguments": {"value": 4}})
                    assert not result.is_error
                    assert result.structured_content == {"answer": answer, "source": source}
                    if mode == "dynamic":
                        direct = await client.call_tool(name, {"value": 4})
                        assert not direct.is_error
                        assert direct.structured_content == {"answer": answer, "source": source}
                missing = await client.call_tool("call_tool", {"name": "missing__tool", "arguments": {}})
                assert missing.is_error

    asyncio.run(asyncio.wait_for(exercise(), timeout=60))


@pytest.mark.parametrize("mode", ["dynamic", "both", "proxy"])
@pytest.mark.parametrize("modern", [False, True])
def test_search_window_at_mcp_boundary(tmp_path, mode, modern):
    params = _server(tmp_path, "--mode", mode, "--max-loaded", "2")

    async def exercise():
        notifications = []
        changed = asyncio.Event()

        async def on_message(message):
            if getattr(message, "method", None) == "notifications/tools/list_changed":
                notifications.append(message)
                changed.set()

        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write, message_handler=on_message) as client:
                if modern:
                    await client.discover()
                    assert client.protocol_version == "2026-07-28"
                else:
                    await client.initialize()
                    assert client.protocol_version < "2026-07-28"
                before = (await client.list_tools()).tools
                assert {tool.name for tool in before} == {"search_tools", "call_tool"}
                if modern:
                    async with listen(client, tools_list_changed=True) as subscription:
                        await check(client, before, notifications, changed)
                        with pytest.raises(TimeoutError):
                            await asyncio.wait_for(anext(subscription), timeout=0.2)
                else:
                    await check(client, before, notifications, changed)

    async def check(client, before, notifications, changed):
        found = await client.call_tool("search_tools", {"query": "arithmetic calculation number", "max_results": 3})
        assert not found.is_error
        text = _text(found)
        assert all(name in text for name in NAMES)
        after = (await client.list_tools()).tools
        visible = {tool.name for tool in after} - {"search_tools", "call_tool"}
        if modern or mode == "proxy":
            assert after == before
            assert "not in your tool list" in text
            assert not visible
        else:
            await asyncio.wait_for(changed.wait(), timeout=5)
            assert len(visible) == 2
            direct_line = text.split("Available directly in your tool list: ", 1)[1].split(".", 1)[0]
            proxy_line = text.split("Not in your tool list; use call_tool(name, arguments): ", 1)[1].split(".", 1)[0]
            assert all(name in direct_line for name in visible)
            assert all(name in proxy_line for name in NAMES - visible)
            assert len(notifications) == 1
        again = await client.call_tool("search_tools", {"query": "arithmetic calculation number", "max_results": 3})
        assert not again.is_error
        assert (await client.list_tools()).tools == after
        assert len(notifications) == (1 if not modern and mode != "proxy" else 0)
        for name, (answer, _) in ANSWERS.items():
            proxy = await client.call_tool("call_tool", {"name": name, "arguments": {"value": 4}})
            assert not proxy.is_error
            assert proxy.structured_content["answer"] == answer
            direct = await client.call_tool(name, {"value": 4})
            assert bool(direct.is_error) == (name not in visible)
        wrong = await client.call_tool("call_tool", {"name": "kit__alpha_calculate", "arguments": {"value": "not an integer"}})
        assert wrong.is_error and "value" in _text(wrong)
        assert (await client.list_tools()).tools == after

    asyncio.run(asyncio.wait_for(exercise(), timeout=60))


def test_legacy_window_eviction_uses_last_call(tmp_path):
    params = _server(tmp_path, "--mode", "both", "--max-loaded", "2")

    async def exercise():
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as client:
                await client.initialize()
                for query in ("alpha", "beta"):
                    await client.call_tool("search_tools", {"query": query})
                await client.call_tool("call_tool", {"name": "kit__alpha_calculate", "arguments": {"value": 4}})
                await client.call_tool("search_tools", {"query": "gamma"})
                visible = {tool.name for tool in (await client.list_tools()).tools}
                assert visible == {"search_tools", "call_tool", "kit__alpha_calculate", "kit__gamma_calculate"}
                evicted = await client.call_tool("kit__beta_calculate", {"value": 4})
                assert evicted.is_error
                proxy = await client.call_tool("call_tool", {"name": "kit__beta_calculate", "arguments": {"value": 4}})
                assert not proxy.is_error and proxy.structured_content["answer"] == 11

    asyncio.run(asyncio.wait_for(exercise(), timeout=60))


def test_modern_and_legacy_requests_do_not_share_visibility():
    import mcp.types as types
    from mcp.shared.memory import create_client_server_memory_streams
    from mcp_toolkit.config import Settings
    from mcp_toolkit.gateway import Gateway
    from mcp_toolkit.main import build_server

    class Source:
        name = "source"
        instructions = None
        tools = [
            types.Tool(name="alpha", description="Alpha capability", input_schema={"type": "object"}),
            types.Tool(name="beta", description="Beta capability", input_schema={"type": "object"}),
        ]

        async def call(self, tool, arguments):
            return types.CallToolResult(content=[types.TextContent(type="text", text=tool)])

    async def exercise():
        gw = Gateway([Source()], Settings(mode="both", max_loaded=1, use_embeddings=False))
        async with create_client_server_memory_streams() as (legacy_streams, legacy_server_streams):
            async with create_client_server_memory_streams() as (modern_streams, modern_server_streams):
                legacy_server, modern_server = build_server(gw), build_server(gw)
                tasks = [
                    asyncio.create_task(legacy_server.run(*legacy_server_streams, legacy_server.create_initialization_options())),
                    asyncio.create_task(modern_server.run(*modern_server_streams, modern_server.create_initialization_options())),
                ]
                try:
                    async with ClientSession(*legacy_streams) as legacy, ClientSession(*modern_streams) as modern:
                        await legacy.initialize()
                        await modern.discover()
                        assert legacy.protocol_version < "2026-07-28"
                        assert modern.protocol_version == "2026-07-28"
                        await legacy.call_tool("search_tools", {"query": "alpha"})
                        legacy_before = (await legacy.list_tools()).tools
                        assert {tool.name for tool in legacy_before} == {"search_tools", "call_tool", "source__alpha"}
                        async with listen(modern, tools_list_changed=True) as subscription:
                            before = (await modern.list_tools()).tools
                            assert {tool.name for tool in before} == {"search_tools", "call_tool"}
                            found = await modern.call_tool("search_tools", {"query": "beta"})
                            assert "source__beta" in _text(found)
                            assert (await modern.list_tools()).tools == before
                            assert (await legacy.list_tools()).tools == legacy_before
                            result = await modern.call_tool("call_tool", {"name": "source__beta", "arguments": {}})
                            assert not result.is_error and _text(result) == "beta"
                            with pytest.raises(TimeoutError):
                                await asyncio.wait_for(anext(subscription), timeout=0.2)
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)

    asyncio.run(asyncio.wait_for(exercise(), timeout=30))
