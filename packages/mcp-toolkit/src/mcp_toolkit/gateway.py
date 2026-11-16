import asyncio
import logging
from typing import Any

import mcp.types as types
from mcp.server.subscriptions import InMemorySubscriptionBus, ToolsListChanged
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .catalog import Catalog, Entry
from .config import Settings
from .downstream import Downstream, ToolSource
from .search import HybridSearch

log = logging.getLogger("vulcanus_mcp")

SEARCH = "search_tools"
CALL = "call_tool"


class SessionState(BaseModel):
    """Request-specific protocol and session, with the legacy window shared by this stdio gateway."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    session: Any = None
    modern: bool = False
    loaded: dict[str, int] = Field(default_factory=dict)


def text_result(text: str, error: bool = False) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=text)], is_error=error)


def problems(tool: str, e: ValidationError) -> str:
    """What is wrong with the arguments, one clause per field, for whoever sent them."""
    return f"Invalid arguments for {tool}: " + "; ".join(f"{'.'.join(map(str, err['loc'])) or 'arguments'}: {err['msg']}" for err in e.errors())


def invalid_arguments(tool: str, e: ValidationError) -> types.CallToolResult:
    return text_result(problems(tool, e), error=True)


def describe(e: Entry) -> str:
    params = "; ".join(f"{n} ({t}{', required' if req else ''}){': ' + d if d else ''}" for n, t, d, req in e.params) or "no parameters"
    return f"- {e.name}: {e.description or e.short}\n    parameters: {params}"


class Gateway:
    """`settings.mode`: dynamic = tools found by a search join the session's tool list (tools/list_changed); proxy = they are only run through call_tool;
    both (default) = either works, which is what agents of different strength need."""

    def __init__(self, downstreams: list[ToolSource], settings: Settings):
        from .tools.base.call_tool import CallTool
        from .tools.base.search_tools import SearchTools
        self.global_tools = {tool.name: tool for tool in (SearchTools(self), CallTool(self))}
        self.downstreams, self.settings = downstreams, settings
        self.mode, self.top_k, self.max_loaded = settings.mode, settings.top_k, settings.max_loaded
        self._state = SessionState()
        self._clock = 0
        self._refresh_lock = asyncio.Lock()
        self.bus = InMemorySubscriptionBus()  # clients on the 2026-07-28 protocol hear about changes through subscriptions/listen
        self.rebuild()

    def instructions(self) -> str:
        return ("Most tools are hidden. Before writing code or a script for a task, call search_tools with the user's request: a tool may already do it. "
                "Run what it finds, and write your own code only when nothing fits.")

    def unavailable_direct(self, name: str) -> types.CallToolResult:
        return text_result(f"Tool {name!r} is not in your tool list. Use {CALL} with its exact name and arguments.", error=True)

    async def notify_legacy_window_changed(self, st: SessionState) -> None:
        try:
            await st.session.send_tool_list_changed()
        except Exception:  # noqa: BLE001 - client may have disconnected
            log.debug("could not send tools/list_changed", exc_info=True)

    def rebuild(self):
        self.catalog = Catalog(self.downstreams)
        self.by_server = {d.name: d for d in self.downstreams}
        searched = getattr(self, "engine", None) is not None and self.engine.warming
        self.engine = HybridSearch([e.text for e in self.catalog.entries], self.settings.use_embeddings, [e.summary for e in self.catalog.entries])
        if searched:  # an agent is using this gateway: the new tool list is embedded right away
            self.engine.warm()
        for name in [n for n in self._state.loaded if n not in self.catalog.by_name]:  # tools that vanished from their server leave the list
            del self._state.loaded[name]

    async def on_downstream_change(self, d: Downstream):
        async with self._refresh_lock:
            before = [entry.exposed() for entry in self.catalog.entries]
            await d.refresh()
            self.rebuild()
            if before != [entry.exposed() for entry in self.catalog.entries]:
                await self.notify_tools_changed()

    async def notify_tools_changed(self) -> None:
        """Tell the agent to read tools/list again, whichever protocol it speaks."""
        await self.bus.publish(ToolsListChanged())  # 2026-07-28: delivered to open subscriptions/listen streams
        if self._state.session is not None:  # earlier protocols: a notification on the connection
            try:
                await self._state.session.send_tool_list_changed()
            except Exception:  # noqa: BLE001 - nobody left to tell
                log.debug("could not send tools/list_changed", exc_info=True)

    def state(self, session, protocol_version: str) -> SessionState:
        modern = protocol_version >= "2026-07-28"
        if not modern:
            self._state.session = session
        return SessionState.model_construct(session=session, modern=modern, loaded=self._state.loaded)

    def visible(self, st: SessionState) -> list[types.Tool]:
        tools = [tool.definition for tool in self.global_tools.values()]
        if not st.modern and self.mode in ("both", "dynamic"):
            tools += [self.catalog.entries[self.catalog.by_name[n]].exposed() for n in st.loaded if n in self.catalog.by_name]
        return tools

    def touch(self, st: SessionState, name: str) -> None:
        self._clock += 1
        st.loaded[name] = self._clock

    def load(self, st: SessionState, names: list[str]) -> bool:
        """Load highest-ranked matches first in priority; report only actual list changes."""
        before = tuple(st.loaded)
        for name in reversed(names):
            self.touch(st, name)
        while len(st.loaded) > self.max_loaded:
            del st.loaded[min(st.loaded, key=st.loaded.get)]
        return tuple(st.loaded) != before
