import asyncio

import mcp.types as types
from pydantic import BaseModel, Field

from memory_mcp.gateway import SessionState
from memory_mcp.global_tool import GlobalTool

from .remember import Kind
from .shared import line, memory_errors, result


class RecallArgs(BaseModel):
    query: str | None = Field(None, description="What you want to remember, in natural language. Leave empty to get the pinned and most important memories")
    scope: str | None = Field(None, description="Only this scope, e.g. 'user' or 'project:legacy'. Default: user plus current project.")
    kind: Kind | None = Field(None, description="Only this kind of memory")
    entity: str | None = Field(None, description="Only memories about this person, place or thing")
    as_of: str | None = Field(None, description="ISO date: what was believed true on that day (e.g. 2025-01-31), ignoring later changes")
    include_history: bool = Field(False, description="Also return replaced, retracted and archived memories (marked with their status)")
    limit: int = Field(8, ge=1, le=30, description="Direct matches to return; memories linked through shared entities come on top")
    hops: int = Field(1, ge=0, le=2, description="How many entity links to follow for related memories (0 = direct matches only)")
    redact: bool = Field(False, description="Replace personal data (names, emails, phones, addresses, ids...) in what is returned with placeholders like "
                                            "[GIVEN_NAME_1]. Use it before the memories are quoted to a third party; the memory itself is untouched")


class Recall(GlobalTool[RecallArgs]):
    name = "memory_recall"
    description = (
        "Search long-term memory. Call it at the start of a task, and whenever the user refers to something from the past or to their own preferences, "
        "people or projects. Matches by words and by meaning, and also returns related memories linked through shared entities (marked 'via'). "
        "With no query it returns pinned and most important memories."
    )

    @memory_errors
    async def run(self, st: SessionState, args: RecallArgs) -> types.CallToolResult:
        values = args.model_dump(exclude={"redact"})
        values["scope"] = args.scope if args.scope is not None else self.gateway.scopes
        hits = await asyncio.to_thread(self.gateway.memory.recall, **values)
        if not hits:
            hint = "" if args.include_history else " (Try include_history=true to also search replaced or forgotten ones.)"
            return result("No memories match." + hint + " If the user is telling you something now that is worth keeping, save it with memory_remember.", {"memories": []})
        text = "\n".join(line(h.memory, f"  ← related via {h.via}" if h.via else "") for h in hits)
        if args.redact:  # one pass over everything, so [GIVEN_NAME_1] means the same person in every line; no structured copy that could leak the originals
            text = (await asyncio.to_thread(self.gateway.redactor().redact, text)).redacted_text + "\n(personal data redacted)"
            return types.CallToolResult(content=[types.TextContent(type="text", text=text)])
        return result(text, {"memories": [{**h.memory.to_dict(), "score": h.score, "via": h.via} for h in hits]})
