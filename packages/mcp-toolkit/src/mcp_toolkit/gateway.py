import logging
from typing import Any

import mcp.types as types
from mcp.server.subscriptions import InMemorySubscriptionBus
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .catalog import Catalog, Entry, ToolSource
from .config import Settings
from .search import HybridSearch
from .validation import problems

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


def invalid_arguments(tool: str, e: ValidationError) -> types.CallToolResult:
    return text_result(problems(tool, e), error=True)


def describe(e: Entry) -> str:
    params = "; ".join(f"{n} ({t}{', required' if req else ''}){': ' + d if d else ''}" for n, t, d, req in e.params) or "no parameters"
    return f"- {e.name}: {e.description or e.short}\n    parameters: {params}"


class Gateway:
    """`settings.mode`: dynamic = tools found by a search join the session's tool list (tools/list_changed); proxy = they are only run through call_tool;
    both (default) = either works, which is what agents of different strength need."""

    def __init__(self, sources: list[ToolSource], settings: Settings):
        from .tools.base.call_tool import CallTool
        from .tools.base.search_tools import SearchTools
        self.global_tools = {tool.name: tool for tool in (SearchTools(self), CallTool(self))}
        self.sources, self.settings = sources, settings
        self.mode, self.top_k, self.max_loaded = settings.mode, settings.top_k, settings.max_loaded
        self._state = SessionState()
        self._clock = 0
        self.bus = InMemorySubscriptionBus()  # clients on the 2026-07-28 protocol subscribe through subscriptions/listen
        self.catalog = Catalog(sources)
        self.by_server = {source.name: source for source in sources}
        self.engine = HybridSearch([e.text for e in self.catalog.entries], settings.use_embeddings, [e.summary for e in self.catalog.entries])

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
