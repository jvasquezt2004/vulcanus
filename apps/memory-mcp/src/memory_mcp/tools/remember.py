import asyncio
from typing import Literal

import mcp.types as types
from pydantic import BaseModel, Field

from memory_mcp.gateway import SessionState
from memory_mcp.global_tool import GlobalTool

from .shared import line, memory_errors, result

Kind = Literal["fact", "preference", "episode", "summary", "core"]


class RememberArgs(BaseModel):
    text: str = Field(min_length=1, description="One self-contained statement, e.g. 'Ana lives in Berlin' (not 'she moved')")
    kind: Kind = Field("fact", description="fact: something true; preference: how the user likes things; episode: something that happened; core: an always-relevant rule")
    scope: str | None = Field(None, description="Default: current project if configured, otherwise user. Explicit 'user' is global; any explicit project scope is allowed.")
    entities: list[str] = Field(default_factory=list, description="The people, places, projects or things it is about, e.g. ['Ana', 'Berlin']; they link memories together")
    importance: float = Field(0.5, ge=0, le=1, description="0..1. How badly forgetting it would hurt; low importance fades with time")
    confidence: float = Field(1.0, ge=0, le=1, description="0..1. How sure you are it is true (use less than 1 for guesses)")
    pinned: bool = Field(False, description="Always returned first and never forgotten by decay; for the few things every conversation needs")
    source: str | None = Field(None, description="Where it came from, e.g. 'user said so' or a file path")
    valid_from: str | None = Field(None, description="ISO date since when it is true, if not today (e.g. 2024-05-01)")


class Remember(GlobalTool[RememberArgs]):
    name = "memory_remember"
    description = (
        "Save a durable fact, preference or event to long-term memory (kept between conversations). Save things worth knowing next time, not chatter. "
        "Write each memory as a full sentence and list the entities it is about. If similar memories already exist they are returned: when the new "
        "statement replaces or contradicts one, call memory_update on it instead of keeping both. Passwords, keys and tokens are refused: never try to store them."
    )

    @memory_errors
    async def run(self, st: SessionState, args: RememberArgs) -> types.CallToolResult:
        values = args.model_dump()
        values["scope"] = args.scope if args.scope is not None else (self.gateway.project_scope or "user")
        done = await asyncio.to_thread(self.gateway.memory.remember, **values)
        m = done.memory
        if not done.created:
            return result(f"Already remembered as #{m.id} (links merged): {line(m)}", {"id": m.id, "created": False})
        text = f"Saved: {line(m)}"
        if done.similar:
            text += (f"\nClose to what you already know. If #{m.id} replaces or contradicts one of these, call memory_update(id=<old id>, by={m.id}) so the old "
                     "one stays in history as superseded; if both are true, ignore this:\n"
                     + "\n".join(f"- {line(s.memory)}  [similarity {s.similarity}]" for s in done.similar))
        return result(text, {"id": m.id, "created": True, "similar": [{"id": s.memory.id, "similarity": s.similarity} for s in done.similar]})
