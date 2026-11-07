import asyncio
import logging
import json
from contextlib import AsyncExitStack
from typing import Protocol

import anyio
import httpx2
import mcp.types as types
from mcp import ClientSession, StdioServerParameters
from mcp.client import IncomingMessage
from mcp.client.subscriptions import ListenNotSupportedError, listen
from mcp.client.stdio import stdio_client
from mcp.client.streamable_http import streamable_http_client

from .config import ServerConfig

log = logging.getLogger("vulcanus_mcp")

CATALOG_URI = "mcp-toolkit://catalog"


class ToolSource(Protocol):
    """Anything that offers tools: a server behind the gateway (`Downstream`) or the tools of this project (`LocalSource`)."""

    tools: list[types.Tool]
    instructions: str | None

    @property
    def name(self) -> str: ...

    async def call(self, tool: str, arguments: dict) -> types.CallToolResult: ...


class Downstream:
    """One real MCP server. `tools` is its last known tool list; `on_change` is awaited when the server announces that the list changed."""

    def __init__(self, cfg: ServerConfig, on_change=None):
        self.cfg = cfg
        self.on_change = on_change
        self.session: ClientSession | None = None
        self.tools: list[types.Tool] = []
        self.instructions: str | None = None
        self._uses_catalog = False
        self._tasks: set[asyncio.Task] = set()  # a task nobody references can be collected before it finishes
        self._refresh_lock = asyncio.Lock()

    @property
    def name(self) -> str:
        return self.cfg.name

    async def _handler(self, message: IncomingMessage):
        if isinstance(message, types.ToolListChangedNotification) and self.on_change:
            task = asyncio.create_task(self.on_change(self))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)

    async def connect(self, stack: AsyncExitStack, timeout: float = 60.0) -> bool:
        """Open the connection inside `stack` (the caller closes it). False if the server could not be reached."""
        try:
            # The timeout covers only the awaits that return (initialize, list_tools): a cancel scope must not wrap the contexts that `stack` closes later.
            if self.cfg.command:
                params = StdioServerParameters(command=self.cfg.command, args=self.cfg.args, env=self.cfg.env or None)
                read, write = await stack.enter_async_context(stdio_client(params))
            else:
                assert self.cfg.url
                http = await stack.enter_async_context(httpx2.AsyncClient(headers=self.cfg.headers or None))
                read, write = await stack.enter_async_context(streamable_http_client(self.cfg.url, http_client=http))
            self.session = await stack.enter_async_context(ClientSession(read, write, message_handler=self._handler))
            with anyio.fail_after(timeout):
                init = await self.session.initialize()
                self.instructions = init.instructions
                await self.refresh()
            return True
        except Exception as e:  # noqa: BLE001 - a dead server must not take the others down
            log.error("cannot connect to MCP server %r: %s", self.name, e)
            self.session = None
            return False

    def start_listening(self, stack: AsyncExitStack) -> None:
        """Follow modern subscription streams; older servers send notifications directly."""
        async def watch():
            try:
                async with listen(self.session, tools_list_changed=True) as subscription:
                    # Refetch after the acknowledgement to close the initial discovery gap.
                    if self.on_change:
                        await self.on_change(self)
                    async for _ in subscription:
                        if self.on_change:
                            await self.on_change(self)
            except ListenNotSupportedError:
                pass
            except asyncio.CancelledError:
                raise
            except Exception:
                log.debug("could not listen for tool changes from %r", self.name, exc_info=True)

        task = asyncio.create_task(watch())

        async def stop():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

        stack.push_async_callback(stop)

    async def refresh(self) -> list[types.Tool]:
        if self.session is None:
            raise RuntimeError(f"MCP server {self.name!r} is not connected")
        async with self._refresh_lock:
            tools = await self._catalog_tools()
            self._uses_catalog = tools is not None
            if tools is None:
                tools = []
                cursor = None
                while True:
                    page = await self.session.list_tools(params=types.PaginatedRequestParams(cursor=cursor) if cursor else None)
                    tools.extend(page.tools)
                    cursor = page.next_cursor
                    if not cursor:
                        break
            self.tools = tools
            return tools

    async def _catalog_tools(self) -> list[types.Tool] | None:
        """Use a toolkit catalog, falling back only when the resource is unavailable."""
        try:
            result = await self.session.read_resource(CATALOG_URI)
        except Exception:
            log.debug("toolkit catalog unavailable from %r; using tools/list", self.name, exc_info=True)
            return None
        try:
            if len(result.contents) != 1 or not isinstance(result.contents[0], types.TextResourceContents):
                raise ValueError("catalog must contain one text resource")
            data = json.loads(result.contents[0].text)
            if not isinstance(data, list):
                raise ValueError("catalog must be a list")
            tools = [types.Tool.model_validate(item) for item in data]
            if len({tool.name for tool in tools}) != len(tools):
                raise ValueError("catalog contains duplicate tool names")
            return tools
        except Exception:
            # A malformed toolkit catalog must not expose its discovery wrappers as tools.
            log.warning("invalid toolkit catalog from %r", self.name, exc_info=True)
            return []

    async def call(self, tool: str, arguments: dict) -> types.CallToolResult:
        if self.session is None:
            return self._error(f"MCP server {self.name!r} is not connected")
        try:
            if self._uses_catalog:
                result = await self.session.call_tool("call_tool", {"name": tool, "arguments": arguments})
            else:
                result = await self.session.call_tool(tool, arguments)
        except Exception as e:  # noqa: BLE001 - the agent should read what went wrong, not see the gateway crash
            return self._error(f"{tool} failed: {e}")
        if not isinstance(result, types.CallToolResult):
            return self._error(f"{tool} did not finish (it asked for more input, which the gateway cannot relay)")
        return result

    @staticmethod
    def _error(text: str) -> types.CallToolResult:
        return types.CallToolResult(content=[types.TextContent(type="text", text=text)], is_error=True)
