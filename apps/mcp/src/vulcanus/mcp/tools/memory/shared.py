"""What the memory tools have in common: errors become tool errors, and memories are written the same way everywhere."""

from functools import wraps

import mcp.types as types

from vulcanus.mcp.gateway import text_result
from vulcanus.memory import Memory, MemoryStoreError, iso


def memory_errors(run):
    """A request the memory refuses ("memory 7 not found", "purge needs confirm") reaches the agent as a tool error with the reason."""

    @wraps(run)
    async def wrapper(self, state, args):
        try:
            return await run(self, state, args)
        except MemoryStoreError as e:
            return text_result(str(e), error=True)

    return wrapper


def result(text: str, data: dict) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=text)], structured_content=data)


def day(t: float | None) -> str:
    return (iso(t) or "")[:10]


def line(m: Memory, extra: str = "") -> str:
    """#12 [fact/user] Ana lives in Berlin  (Ana, Berlin · importance 0.8 · pinned · since 2026-11-06)"""
    notes = [", ".join(m.entities)] if m.entities else []
    if m.importance != 0.5:
        notes.append(f"importance {m.importance:g}")
    if m.confidence != 1.0:
        notes.append(f"confidence {m.confidence:g}")
    if m.pinned:
        notes.append("pinned")
    if m.status != "active":
        notes.append(f"{m.status} {day(m.valid_to)}".strip() if m.valid_to else m.status)
    notes.append(f"since {day(m.valid_from)}")
    return f"#{m.id} [{m.kind}/{m.scope}] {m.text}  ({' · '.join(notes)}){extra}"
