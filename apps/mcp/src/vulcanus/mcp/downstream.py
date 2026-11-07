import asyncio
import logging
from contextlib import AsyncExitStack
from typing import Protocol

import anyio
import httpx2
import mcp.types as types
from mcp import ClientSession, StdioServerParameters
from mcp.client import IncomingMessage
from mcp.client.stdio import stdio_client
from mcp.client.streamable_http import streamable_http_client

from .config import ServerConfig

log = logging.getLogger("vulcanus_mcp")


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
        self._tasks: set[asyncio.Task] = set()  # a task nobody references can be collected before it finishes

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

    async def refresh(self) -> list[types.Tool]:
        if self.session is None:
            raise RuntimeError(f"MCP server {self.name!r} is not connected")
        tools: list[types.Tool] = []
        cursor = None
        while True:
            page = await self.session.list_tools(params=types.PaginatedRequestParams(cursor=cursor) if cursor else None)
            tools += page.tools
            cursor = page.next_cursor
            if not cursor:
                break
        self.tools = tools
        return tools

    async def call(self, tool: str, arguments: dict) -> types.CallToolResult:
        if self.session is None:
            return self._error(f"MCP server {self.name!r} is not connected")
        try:
            result = await self.session.call_tool(tool, arguments)
        except Exception as e:  # noqa: BLE001 - the agent should read what went wrong, not see the gateway crash
            return self._error(f"{tool} failed: {e}")
        if not isinstance(result, types.CallToolResult):
            return self._error(f"{tool} did not finish (it asked for more input, which the gateway cannot relay)")
        return result

    @staticmethod
    def _error(text: str) -> types.CallToolResult:
        return types.CallToolResult(content=[types.TextContent(type="text", text=text)], is_error=True)
