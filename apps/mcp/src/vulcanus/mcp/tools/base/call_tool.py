import time

import mcp.types as types
from pydantic import BaseModel, Field

from vulcanus.mcp.catalog import Entry
from vulcanus.mcp.gateway import CALL, SEARCH, Gateway, SessionState, text_result
from vulcanus.mcp.global_tool import GlobalTool


class CallArgs(BaseModel):
    name: str = Field(description="Exact tool name from search_tools")
    arguments: dict = Field(default_factory=dict, description="Arguments as described by search_tools")




def coerce(entry: Entry, arguments: dict) -> dict:
    """Small models send numbers and booleans as strings: fix what the tool's schema makes unambiguous."""
    kinds = {n: t for n, t, _, _ in entry.params}
    out = dict(arguments)
    for k, v in arguments.items():
        try:
            if kinds.get(k) == "integer" and isinstance(v, (str, float)):
                out[k] = int(float(v))
            elif kinds.get(k) == "number" and isinstance(v, str):
                out[k] = float(v)
            elif kinds.get(k) == "boolean" and isinstance(v, str):
                out[k] = v.strip().lower() in ("true", "1", "yes")
            elif kinds.get(k) == "string" and v is not None and not isinstance(v, str):
                out[k] = str(v)
        except ValueError:
            pass
    return out


async def run(gw: Gateway, st: SessionState, name: str, arguments: dict) -> types.CallToolResult:
    """Run a tool of a server behind the gateway, whether the agent reached it through `call_tool` or found it in its own list."""
    index = gw.catalog.by_name.get(name)
    if index is None:
        # The always-visible tools (memory_*) are not in the catalog, but an agent that was told to go through call_tool will try them, with or
        # without the "<server>__" prefix it learned from the other tools.
        own = gw.global_tools.get(name.rsplit("__", 1)[-1])
        if own is not None and own.name != CALL:
            return await own.execute(st, arguments)
        return text_result(f"Unknown tool {name!r}. Use {SEARCH} to find the right name.", error=True)
    entry = gw.catalog.entries[index]
    if name in st.loaded:
        st.loaded[name] = time.time()  # in use: the last to leave the tool list
    return await gw.by_server[entry.server].call(entry.tool.name, coerce(entry, arguments))


class CallTool(GlobalTool[CallArgs]):
    name = CALL
    description = "Run a tool that search_tools returned. Use it when that tool is not in your own tool list."

    async def run(self, st: SessionState, args: CallArgs) -> types.CallToolResult:
        return await run(self.gateway, st, args.name, args.arguments)
