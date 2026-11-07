import asyncio
from typing import Literal

import mcp.types as types
from pydantic import BaseModel, Field, model_validator

from memory_mcp.gateway import SessionState
from memory_mcp.global_tool import GlobalTool

from .shared import line, memory_errors, result


class ConsolidateArgs(BaseModel):
    action: Literal["propose", "commit"] = Field(description="propose: list groups of memories that could be merged; commit: store your summary of a group")
    scope: str | None = Field(None, description="propose: only this scope; default user plus current project")
    group_by: Literal["similarity", "entity"] = Field("similarity", description="propose: near-duplicates, or everything about the same entity")
    min_size: int = Field(2, ge=2, description="propose: smallest group worth reporting")
    limit: int = Field(5, ge=1, le=20, description="propose: most groups returned")
    source_ids: list[int] | None = Field(None, description="commit: the memories (from one group, same scope) your summary replaces")
    summary: str | None = Field(None, description="commit: one self-contained text that keeps everything worth keeping from the sources")
    importance: float | None = Field(None, ge=0, le=1, description="commit: default is the highest of the sources")

    @model_validator(mode="after")
    def _commit_needs_its_parts(self):
        if self.action == "commit" and (not self.source_ids or not self.summary):
            raise ValueError("commit needs source_ids and summary")
        return self


class Consolidate(GlobalTool[ConsolidateArgs]):
    name = "memory_consolidate"
    description = (
        "Compress memory. Step 1, action=propose: get groups of redundant or related memories. Step 2, write ONE summary per group yourself and "
        "action=commit it with the group's ids: the summary becomes a memory and the originals are archived (recoverable, and linked as its sources). "
        "Run it when recall returns many overlapping memories."
    )

    @memory_errors
    async def run(self, st: SessionState, args: ConsolidateArgs) -> types.CallToolResult:
        store = self.gateway.memory
        if args.action == "propose":
            clusters = await asyncio.to_thread(store.propose_consolidation, scope=args.scope if args.scope is not None else self.gateway.scopes, group_by=args.group_by, min_size=args.min_size, limit=args.limit)
            if not clusters:
                return result("Nothing worth consolidating.", {"clusters": []})
            text = "\n\n".join(f"Group {n} - {c.reason}:\n" + "\n".join(line(m) for m in c.memories) for n, c in enumerate(clusters, 1))
            text += "\n\nFor each group worth merging, write one summary and call memory_consolidate(action='commit', source_ids=[...], summary='...')."
            return result(text, {"clusters": [{"ids": [m.id for m in c.memories], "entities": c.entities, "reason": c.reason} for c in clusters]})
        summary = await asyncio.to_thread(store.commit_consolidation, args.source_ids, args.summary, importance=args.importance)
        return result(f"Stored: {line(summary)}\nArchived {len(args.source_ids)} source memories (memory_update restore brings one back).",
                      {"summary": summary.to_dict(), "sources": args.source_ids})
