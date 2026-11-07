"""Exercise the installed gateway as a client, including hidden downstream tools."""

import asyncio
import json
import sys
from pathlib import Path

import pytest
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.client.subscriptions import listen


ORDINARY_SERVER = '''
import asyncio
import sys

import mcp.types as types
from mcp.server import Server, ServerRequestContext
from mcp.server.stdio import stdio_server

kind = sys.argv[1]

async def list_tools(ctx: ServerRequestContext, params: types.PaginatedRequestParams | None) -> types.ListToolsResult:
    return types.ListToolsResult(tools=[types.Tool(
        name="calculate", description="Arithmetic calculation for a number",
        input_schema={"type": "object", "properties": {"value": {"type": "integer"}}, "required": ["value"]},
        output_schema={"type": "object", "properties": {"answer": {"type": "integer"}, "source": {"type": "string"}}, "required": ["answer", "source"]},
    )])

async def call_tool(ctx: ServerRequestContext, params: types.CallToolRequestParams) -> types.CallToolResult:
    value = params.arguments["value"]
    answer = value + 7 if kind == "plus" else value * 5
    return types.CallToolResult(content=[types.TextContent(type="text", text=str(answer))],
                                structured_content={"answer": answer, "source": kind})

async def main():
    server = Server(kind, on_list_tools=list_tools, on_call_tool=call_tool)
    async with stdio_server() as (read, write):
        await server.run(read, write, server.create_initialization_options())

asyncio.run(main())
'''

TOOLKIT_SERVER = '''
from pydantic import BaseModel
from mcp_toolkit import Tool, run_server

class Args(BaseModel):
    value: int

class Result(BaseModel):
    answer: int
    source: str

class Triple(Tool[Args, Result]):
    name = "triple"
    description = "Arithmetic calculation tripling a number"

    def run(self, args: Args) -> Result:
        return Result(answer=args.value * 3, source="toolkit")

run_server("inner", [Triple()])
'''


def _params(script: Path, *args: str) -> StdioServerParameters:
    return StdioServerParameters(command=sys.executable, args=[str(script), *args])


def _text(result) -> str:
    return "\n".join(part.text for part in result.content if part.type == "text")


@pytest.mark.parametrize("mode", ["dynamic", "proxy"])
def test_gateway_searches_and_calls_real_downstream_tools(tmp_path, mode):
    ordinary = tmp_path / "ordinary.py"
    ordinary.write_text(ORDINARY_SERVER, encoding="utf-8")
    toolkit = tmp_path / "toolkit_server.py"
    toolkit.write_text(TOOLKIT_SERVER, encoding="utf-8")
    config = tmp_path / "servers.json"
    config.write_text(json.dumps({"mcpServers": {
        "plus": {"command": sys.executable, "args": [str(ordinary), "plus"]},
        "times": {"command": sys.executable, "args": [str(ordinary), "times"]},
        "kit": {"command": sys.executable, "args": [str(toolkit), "--no-embeddings"]},
    }}), encoding="utf-8")

    async def exercise():
        # A fresh toolkit process exposes only the two discovery tools, while its
        # catalog contains its actual routable tools with their original schemas.
        async with stdio_client(_params(toolkit, "--no-embeddings")) as (read, write):
            async with ClientSession(read, write) as inner:
                await inner.initialize()
                assert {t.name for t in (await inner.list_tools()).tools} == {"search_tools", "call_tool"}
                resource = await inner.read_resource("mcp-toolkit://catalog")
                catalog = json.loads(resource.contents[0].text)
                assert len(catalog) == 1
                tool = catalog[0]
                assert tool["name"].endswith("__triple")
                assert "value" in tool["inputSchema"]["properties"]
                assert "answer" in tool["outputSchema"]["properties"]
                inner_name = tool["name"]

        gateway = Path(sys.executable).with_name("mcp-gateway")
        params = StdioServerParameters(command=str(gateway), args=[
            "--config", str(config), "--no-embeddings", "--mode", mode,
            "--top-k", "10", "--connect-timeout", "10",
        ])
        changed = asyncio.Event()

        async def on_message(message):
            if getattr(message, "method", None) == "notifications/tools/list_changed":
                changed.set()

        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write, message_handler=on_message) as client:
                await client.initialize()
                assert {t.name for t in (await client.list_tools()).tools} == {"search_tools", "call_tool"}
                resource = await client.read_resource("mcp-toolkit://catalog")
                outer_catalog = json.loads(resource.contents[0].text)
                names = {t["name"] for t in outer_catalog}
                expected = {"plus__calculate", "times__calculate", "kit__" + inner_name}
                assert names == expected
                found = await client.call_tool("search_tools", {"query": "arithmetic calculation number", "max_results": 10})
                if mode == "dynamic":
                    await asyncio.wait_for(changed.wait(), timeout=5)
                assert not found.is_error
                assert all(name in _text(found) for name in expected)
                visible = {t.name for t in (await client.list_tools()).tools}
                assert visible == ({"search_tools", "call_tool"} | expected if mode == "dynamic" else {"search_tools", "call_tool"})
                for name, answer, source in [
                    ("plus__calculate", 11, "plus"),
                    ("times__calculate", 20, "times"),
                    ("kit__" + inner_name, 12, "toolkit"),
                ]:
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
    ordinary = tmp_path / "ordinary.py"
    ordinary.write_text(ORDINARY_SERVER, encoding="utf-8")
    config = tmp_path / "servers.json"
    config.write_text(json.dumps({"mcpServers": {
        name: {"command": sys.executable, "args": [str(ordinary), kind]}
        for name, kind in [("one", "plus"), ("two", "plus"), ("three", "times")]
    }}), encoding="utf-8")
    params = StdioServerParameters(command=str(Path(sys.executable).with_name("mcp-gateway")), args=[
        "--config", str(config), "--no-embeddings", "--mode", mode, "--max-loaded", "2",
    ])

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
        names = {"one__calculate", "two__calculate", "three__calculate"}
        found = await client.call_tool("search_tools", {"query": "arithmetic calculation number", "max_results": 3})
        assert not found.is_error
        text = _text(found)
        assert all(name in text for name in names)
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
            assert all(name in proxy_line for name in names - visible)
            assert len(notifications) == 1
        again = await client.call_tool("search_tools", {"query": "arithmetic calculation number", "max_results": 3})
        assert not again.is_error
        assert (await client.list_tools()).tools == after
        assert len(notifications) == (1 if not modern and mode != "proxy" else 0)
        for name in names:
            proxy = await client.call_tool("call_tool", {"name": name, "arguments": {"value": 4}})
            assert not proxy.is_error
            assert proxy.structured_content["answer"] == (20 if name.startswith("three") else 11)
            direct = await client.call_tool(name, {"value": 4})
            assert bool(direct.is_error) == (name not in visible)
        assert (await client.list_tools()).tools == after

    asyncio.run(asyncio.wait_for(exercise(), timeout=60))


MODERN_NESTED_GATEWAY = '''
import asyncio
import sys
from contextlib import AsyncExitStack
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.server.stdio import stdio_server
from mcp_toolkit.config import ServerConfig, Settings
from mcp_toolkit.downstream import Downstream
from mcp_toolkit.gateway import Gateway
from mcp_toolkit.main import build_server

async def main():
    async with AsyncExitStack() as stack:
        source = Downstream(ServerConfig(name="inner", command=sys.executable, args=[sys.argv[1], "--no-embeddings"]))
        read, write = await stack.enter_async_context(stdio_client(StdioServerParameters(command=source.cfg.command, args=source.cfg.args)))
        source.session = await stack.enter_async_context(ClientSession(read, write))
        await source.session.discover()
        assert source.session.protocol_version == "2026-07-28"
        await source.refresh()
        gw = Gateway([source], Settings(mode="dynamic", use_embeddings=False))
        server = build_server(gw)
        async with stdio_server() as (read, write):
            await server.run(read, write, server.create_initialization_options())
asyncio.run(main())
'''


def test_modern_nested_gateway_routes_hidden_tools_through_proxy(tmp_path):
    inner = tmp_path / "inner.py"
    inner.write_text(TOOLKIT_SERVER, encoding="utf-8")
    outer = tmp_path / "outer.py"
    outer.write_text(MODERN_NESTED_GATEWAY, encoding="utf-8")

    async def exercise():
        async with stdio_client(_params(outer, str(inner))) as (read, write):
            async with ClientSession(read, write) as client:
                await client.discover()
                assert client.protocol_version == "2026-07-28"
                before = (await client.list_tools()).tools
                found = await client.call_tool("search_tools", {"query": "arithmetic calculation tripling number"})
                assert "inner__inner__triple" in _text(found)
                result = await client.call_tool("call_tool", {
                    "name": "inner__inner__triple", "arguments": {"value": 4},
                })
                assert not result.is_error
                assert result.structured_content == {"answer": 12, "source": "toolkit"}
                error = await client.call_tool("call_tool", {
                    "name": "inner__inner__triple", "arguments": {"value": "not an integer"},
                })
                assert error.is_error
                assert "value" in _text(error)
                assert (await client.list_tools()).tools == before

    asyncio.run(asyncio.wait_for(exercise(), timeout=60))


CHANGING_SERVER = '''
import asyncio
import mcp.types as types
from mcp.server import Server
from mcp.server.stdio import stdio_server

enabled = True
async def list_tools(ctx, params):
    tools = [types.Tool(name="toggle", description="Change tool availability",
                        input_schema={"type": "object", "properties": {"enabled": {"type": "boolean"}}})]
    if enabled:
        tools.append(types.Tool(name="unique", description="Quasar frobnication",
                                input_schema={"type": "object", "properties": {}}))
    return types.ListToolsResult(tools=tools)

async def call_tool(ctx, params):
    global enabled
    if params.name == "toggle":
        enabled = params.arguments["enabled"]
        await ctx.session.send_tool_list_changed()
        return types.CallToolResult(content=[types.TextContent(type="text", text="changed")])
    if params.name == "unique" and enabled:
        return types.CallToolResult(content=[types.TextContent(type="text", text="available")])
    return types.CallToolResult(content=[types.TextContent(type="text", text="unavailable")], is_error=True)

async def main():
    server = Server("changing", on_list_tools=list_tools, on_call_tool=call_tool)
    async with stdio_server() as (read, write):
        await server.run(read, write, server.create_initialization_options())
asyncio.run(main())
'''


def test_modern_subscription_tracks_real_downstream_catalog_changes(tmp_path):
    downstream = tmp_path / "changing.py"
    downstream.write_text(CHANGING_SERVER, encoding="utf-8")
    config = tmp_path / "servers.json"
    config.write_text(json.dumps({"mcpServers": {
        "changing": {"command": sys.executable, "args": [str(downstream)]},
    }}), encoding="utf-8")
    params = StdioServerParameters(command=str(Path(sys.executable).with_name("mcp-gateway")), args=[
        "--config", str(config), "--no-embeddings", "--mode", "dynamic",
    ])

    async def exercise():
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as client:
                await client.discover()
                assert client.protocol_version == "2026-07-28"
                async with listen(client, tools_list_changed=True) as subscription:
                    async def toggle(enabled):
                        result = await client.call_tool("call_tool", {
                            "name": "changing__toggle", "arguments": {"enabled": enabled},
                        })
                        assert not result.is_error

                    await toggle(False)
                    await asyncio.wait_for(anext(subscription), timeout=5)
                    catalog = await client.read_resource("mcp-toolkit://catalog")
                    assert "changing__unique" not in {tool["name"] for tool in json.loads(catalog.contents[0].text)}
                    missing = await client.call_tool("call_tool", {"name": "changing__unique", "arguments": {}})
                    assert missing.is_error
                    await toggle(False)
                    with pytest.raises(TimeoutError):
                        await asyncio.wait_for(anext(subscription), timeout=0.2)
                    await toggle(True)
                    await asyncio.wait_for(anext(subscription), timeout=5)
                    catalog = await client.read_resource("mcp-toolkit://catalog")
                    assert "changing__unique" in {tool["name"] for tool in json.loads(catalog.contents[0].text)}
                    found = await client.call_tool("search_tools", {"query": "quasar frobnication"})
                    assert "changing__unique" in _text(found)
                    result = await client.call_tool("call_tool", {"name": "changing__unique", "arguments": {}})
                    assert not result.is_error and _text(result) == "available"
                    with pytest.raises(TimeoutError):
                        await asyncio.wait_for(anext(subscription), timeout=0.2)

    asyncio.run(asyncio.wait_for(exercise(), timeout=60))


def test_legacy_window_eviction_uses_last_call(tmp_path):
    ordinary = tmp_path / "ordinary.py"
    ordinary.write_text(ORDINARY_SERVER, encoding="utf-8")
    config = tmp_path / "servers.json"
    config.write_text(json.dumps({"mcpServers": {
        name: {"command": sys.executable, "args": [str(ordinary), "plus"]}
        for name in ("alpha", "beta", "gamma")
    }}), encoding="utf-8")
    params = StdioServerParameters(command=str(Path(sys.executable).with_name("mcp-gateway")), args=[
        "--config", str(config), "--no-embeddings", "--mode", "both", "--max-loaded", "2",
    ])

    async def exercise():
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as client:
                await client.initialize()
                for query in ("alpha", "beta"):
                    await client.call_tool("search_tools", {"query": query})
                await client.call_tool("call_tool", {"name": "alpha__calculate", "arguments": {"value": 4}})
                await client.call_tool("search_tools", {"query": "gamma"})
                visible = {tool.name for tool in (await client.list_tools()).tools}
                assert visible == {"search_tools", "call_tool", "alpha__calculate", "gamma__calculate"}
                evicted = await client.call_tool("beta__calculate", {"value": 4})
                assert evicted.is_error
                proxy = await client.call_tool("call_tool", {"name": "beta__calculate", "arguments": {"value": 4}})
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
