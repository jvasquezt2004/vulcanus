import asyncio

import mcp.types as types
from pydantic import BaseModel, Field

from vulcanus.mcp.gateway import CALL, SEARCH, SessionState, describe, text_result
from vulcanus.mcp.global_tool import GlobalTool


class SearchArgs(BaseModel):
    query: str = Field(min_length=1, description="What the user wants done, in natural language")
    max_results: int | None = Field(None, description="How many tools to return at most (default: the gateway's --top-k)")


class SearchTools(GlobalTool[SearchArgs]):
    name = SEARCH
    description = (
        "Find the tools you need. Most tools of this server are hidden to save context: BEFORE using a tool that is not in your tool list, call search_tools with the user's "
        "request in their own words (the whole request, every part of it, not just keywords). It returns the matching tools with their parameters. "
        "Call it again whenever you need a capability you do not have."
    )

    @property
    def always_available(self) -> list[str]:
        return [name for name in self.gateway.global_tools if name not in (SEARCH, CALL)]

    @property
    def definition(self) -> types.Tool:
        tool = super().definition
        tool.description += ("\nAlways available, NOT hidden and not found by this search: call these directly, not through " + CALL + ": "
                             + ", ".join(self.always_available) + ".")
        tool.description += "\n" + self.gateway.catalog.index_text(self.gateway.downstreams)
        return tool

    async def run(self, st: SessionState, args: SearchArgs) -> types.CallToolResult:
        gw = self.gateway
        k = max(1, min(args.max_results or gw.top_k, 10))
        hits = await asyncio.to_thread(gw.engine.search, args.query, k)
        found = [gw.catalog.entries[j] for j, _ in hits]
        if gw.mode in ("both", "dynamic") and gw.load(st, [e.name for e in found]):
            await gw.notify_tools_changed()
        if not found:
            return text_result("No hidden tool matches that request. Try different words, or tell the user it cannot be done with the available tools. "
                               f"(Not hidden, so not searched: {', '.join(self.always_available)}; call those directly.)")
        how = {"dynamic": "They are now in your tool list; call them directly.", "proxy": f"Run them with {CALL}(name, arguments).",
               "both": f"Call a tool directly if it appears in your tool list; otherwise run it with {CALL}(name, arguments)."}[gw.mode]
        return text_result("\n".join(describe(e) for e in found) + "\n\n" + how)
