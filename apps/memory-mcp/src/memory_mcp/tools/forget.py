import asyncio
from typing import Literal

import mcp.types as types
from pydantic import BaseModel, Field

from memory_mcp.gateway import SessionState
from memory_mcp.global_tool import GlobalTool
from memory_mcp.store import SWEEP_THRESHOLD

from .shared import line, memory_errors, result


class ForgetArgs(BaseModel):
    ids: list[int] | None = Field(None, description="Numbers of the memories to forget (#id from memory_recall). Give ids or query")
    query: str | None = Field(None, description="Forget what matches this search; always previewed first")
    mode: Literal["invalidate", "purge", "sweep"] = Field(
        "invalidate", description="invalidate (default): no longer true or useful, kept in history, reversible with memory_update restore; "
        "purge: erased for good, only when the user asks to delete it; sweep: archive every unpinned memory that faded with time (ids/query ignored)")
    scope: str | None = Field(None, description="query/sweep: only this scope; default user plus current project")
    confirm: bool = Field(False, description="REQUIRED to purge, sweep, or forget by query. Without it nothing changes and you get a preview. "
                                             "Set it only after the user has agreed to the preview")
    threshold: float = Field(SWEEP_THRESHOLD, ge=0, le=1, description="sweep: archive memories whose importance × freshness is under this")
    limit: int = Field(10, ge=1, le=50, description="query: most matches considered")


class Forget(GlobalTool[ForgetArgs]):
    name = "memory_forget"
    description = (
        "Forget memories: retract something wrong or outdated (invalidate, reversible), erase it for good (purge), or let old unused memories fade (sweep). "
        "Purge, sweep and forgetting by query only show a preview until confirm=true: show the preview to the user and get their agreement first."
    )

    @memory_errors
    async def run(self, st: SessionState, args: ForgetArgs) -> types.CallToolResult:
        values = args.model_dump()
        if (args.ids is None or args.mode == "sweep") and args.scope is None:
            values["scope"] = self.gateway.scopes
        done = await asyncio.to_thread(self.gateway.memory.forget, **values)
        lines = "\n".join(line(m) for m in done.memories)
        notes = []
        if done.missing:
            notes.append(f"Not found: {', '.join(f'#{i}' for i in done.missing)}.")
        if done.skipped:
            notes.append(f"Skipped (not active): {', '.join(f'#{i}' for i in done.skipped)}.")
        if not done.memories:
            text = "Nothing to forget. " + " ".join(notes)
        elif done.applied:
            verb = {"invalidate": "Invalidated (kept in history)", "purge": "Erased for good", "sweep": "Archived"}[done.mode]
            text = f"{verb}:\n{lines}\n" + " ".join(notes)
        else:
            what = {"invalidate": "invalidate", "purge": "ERASE FOR GOOD", "sweep": "archive"}[done.mode]
            text = (f"Nothing changed yet. This would {what} {len(done.memories)} memories:\n{lines}\n"
                    f"Show this to the user; if they agree, call memory_forget again with the same arguments and confirm=true. " + " ".join(notes))
        return result(text.strip(), {"mode": done.mode, "applied": done.applied, "needs_confirmation": done.needs_confirmation,
                                     "ids": [m.id for m in done.memories], "missing": done.missing, "skipped": done.skipped})
