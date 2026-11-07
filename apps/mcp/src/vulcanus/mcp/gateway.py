import logging
import time
from typing import Any

import mcp.types as types
from mcp.server.subscriptions import InMemorySubscriptionBus, ToolsListChanged
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from vulcanus.memory import FastEmbedder, MemoryStore

from .catalog import Catalog, Entry
from .config import Settings
from .downstream import Downstream, ToolSource
from .search import HybridSearch

log = logging.getLogger("vulcanus_mcp")

SEARCH = "search_tools"
CALL = "call_tool"


class SessionState(BaseModel):
    """What the agent has loaded. The 2026-07-28 protocol has no connection to key this on (every request is its own exchange), so the
    gateway keeps one: a stdio gateway is started by one agent and serves only it."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    session: Any = None  # the latest server session, to tell a pre-2026 client that its tool list changed
    loaded: dict[str, float] = Field(default_factory=dict)  # tool name -> last use; insertion order is the order of the agent's tool list


def text_result(text: str, error: bool = False) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=text)], is_error=error)


def invalid_arguments(tool: str, e: ValidationError) -> types.CallToolResult:
    problems = "; ".join(f"{'.'.join(map(str, err['loc'])) or 'arguments'}: {err['msg']}" for err in e.errors())
    return text_result(f"Invalid arguments for {tool}: {problems}", error=True)


def describe(e: Entry) -> str:
    params = "; ".join(f"{n} ({t}{', required' if req else ''}){': ' + d if d else ''}" for n, t, d, req in e.params) or "no parameters"
    return f"- {e.name}: {e.description or e.short}\n    parameters: {params}"


class Gateway:
    """`settings.mode`: dynamic = tools found by a search join the session's tool list (tools/list_changed); proxy = they are only run through call_tool;
    both (default) = either works, which is what agents of different strength need."""

    def __init__(self, downstreams: list[ToolSource], settings: Settings):
        from .tools.base.call_tool import CallTool
        from .tools.base.search_tools import SearchTools
        from .tools.memory import MEMORY_TOOLS

        self.memory = MemoryStore(settings.memory_path, FastEmbedder() if settings.use_embeddings else None, auto_sweep=settings.auto_sweep)  # opens its file on first use
        self.global_tools = {tool.name: tool for tool in (SearchTools(self), CallTool(self), *(memory_tool(self) for memory_tool in MEMORY_TOOLS))}
        self.downstreams, self.settings = downstreams, settings
        self.mode, self.top_k, self.max_loaded = settings.mode, settings.top_k, settings.max_loaded
        self._redactor = None
        self._state = SessionState()
        self.bus = InMemorySubscriptionBus()  # clients on the 2026-07-28 protocol hear about changes through subscriptions/listen
        self.rebuild()

    def instructions(self) -> str:
        """What every client puts in the model's context: how the gateway works, how to use the memory, and the few memories worth having at once."""
        from vulcanus.memory.protocol import instructions

        base = "Most tools are hidden. Call search_tools first with the user's request; it returns the other tools you need."
        return instructions(base, self.memory.core_memories() if self.settings.core_chars else [], self.settings.core_chars)

    def redactor(self):
        """The personal-data model, loaded the first time something asks to redact."""
        if self._redactor is None:
            from vulcanus.models.redact.main import Redact

            self._redactor = Redact.load()
        return self._redactor

    def rebuild(self):
        self.catalog = Catalog(self.downstreams)
        self.by_server = {d.name: d for d in self.downstreams}
        self.engine = HybridSearch([e.text for e in self.catalog.entries], self.settings.use_embeddings)
        for name in [n for n in self._state.loaded if n not in self.catalog.by_name]:  # tools that vanished from their server leave the list
            del self._state.loaded[name]

    async def on_downstream_change(self, d: Downstream):
        await d.refresh()
        self.rebuild()
        await self.notify_tools_changed()

    async def notify_tools_changed(self) -> None:
        """Tell the agent to read tools/list again, whichever protocol it speaks."""
        await self.bus.publish(ToolsListChanged())  # 2026-07-28: delivered to open subscriptions/listen streams
        if self._state.session is not None:  # earlier protocols: a notification on the connection
            try:
                await self._state.session.send_tool_list_changed()
            except Exception:  # noqa: BLE001 - nobody left to tell
                log.debug("could not send tools/list_changed", exc_info=True)

    def state(self, session) -> SessionState:
        self._state.session = session
        return self._state

    def visible(self, st: SessionState) -> list[types.Tool]:
        tools = [tool.definition for tool in self.global_tools.values()]
        if self.mode in ("both", "dynamic"):
            tools += [self.catalog.entries[self.catalog.by_name[n]].exposed() for n in st.loaded if n in self.catalog.by_name]
        return tools

    def load(self, st: SessionState, names: list[str]) -> bool:
        """Add tools to the session; True if the list the agent sees changed. The least recently used leave when `max_loaded` is exceeded."""
        changed, now = False, time.time()
        for n in names:
            changed |= n not in st.loaded
            st.loaded[n] = now
        while len(st.loaded) > self.max_loaded:
            del st.loaded[min(st.loaded, key=lambda n: st.loaded[n])]
            changed = True
        return changed
