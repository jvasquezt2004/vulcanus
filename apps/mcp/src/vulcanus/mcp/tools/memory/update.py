import asyncio
from typing import Literal

import mcp.types as types
from pydantic import BaseModel, Field

from vulcanus.mcp.gateway import SessionState
from vulcanus.mcp.global_tool import GlobalTool

from .shared import line, memory_errors, result


class UpdateArgs(BaseModel):
    id: int = Field(description="The memory's number (the #id shown by memory_recall)")
    action: Literal["supersede", "edit", "restore"] = Field(
        "supersede", description="supersede (default): the fact changed, a new version replaces it and the old one stays in history; "
        "edit: fix this memory in place (typo, importance, confidence, pinned, entities); restore: bring back a forgotten or archived memory")
    text: str | None = Field(None, description="supersede: the new version of the fact. edit: the corrected text")
    by: int | None = Field(None, description="supersede only: id of an existing memory that replaces this one, instead of giving new text")
    importance: float | None = Field(None, ge=0, le=1)
    confidence: float | None = Field(None, ge=0, le=1)
    pinned: bool | None = None
    entities: list[str] | None = Field(None, description="The entities of the NEW version, e.g. ['Ana', 'Munich'] after a move. Default: the old ones are kept, so pass this whenever the change "
                                                        "drops or adds a person, place or thing")
    valid_from: str | None = Field(None, description="supersede: ISO date since when the new version is true (default: now)")


class Update(GlobalTool[UpdateArgs]):
    name = "memory_update"
    description = (
        "Change a memory. When a fact changes ('Ana moved to Munich'), supersede the old one: the new version becomes current and the old one stays "
        "in history, so nothing is lost and past questions still work. Use edit only for corrections that do not change what is true."
    )

    @memory_errors
    async def run(self, st: SessionState, args: UpdateArgs) -> types.CallToolResult:
        done = await asyncio.to_thread(self.gateway.memory.update, args.id, **args.model_dump(exclude={"id"}))
        text = f"Now current: {line(done.memory)}"
        if done.previous is not None:
            text += f"\nReplaced (kept in history): {line(done.previous)}"
        return result(text, {"memory": done.memory.to_dict(), "previous": done.previous.to_dict() if done.previous else None})
