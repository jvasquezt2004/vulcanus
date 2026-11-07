import asyncio

import mcp.types as types
from pydantic import BaseModel, Field

from memory_mcp.gateway import SessionState
from memory_mcp.global_tool import GlobalTool

from .shared import line, memory_errors, result


class ExploreArgs(BaseModel):
    entity: str | None = Field(None, description="A person, place or thing to look at. Leave empty for an overview of the whole memory")
    scope: str | None = Field(None, description="Only this scope; default user plus current project (export always includes all scopes)")
    depth: int = Field(1, ge=1, le=3, description="How many links away to look for related entities")
    include_history: bool = Field(False, description="Show the entity's full timeline, including replaced and forgotten memories")
    limit: int = Field(20, ge=1, le=100)
    export_to: str | None = Field(None, description="Instead of looking: write the WHOLE memory (with history, entities and aliases) as JSON to this new file. "
                                                    "Nothing is overwritten; the file is readable only by the user")


class Explore(GlobalTool[ExploreArgs]):
    name = "memory_explore"
    description = (
        "Look at the memory's structure instead of searching it. With an entity: everything known about it, the entities connected to it, and with "
        "include_history its timeline of changes. With none: how many memories there are by status, kind and scope, how many have faded, and the "
        "most-mentioned entities. With export_to: back up the whole memory to a JSON file."
    )

    @memory_errors
    async def run(self, st: SessionState, args: ExploreArgs) -> types.CallToolResult:
        if args.export_to:
            count = await asyncio.to_thread(self.gateway.memory.export_to_file, args.export_to)
            return result(f"Exported {count} memories to {args.export_to}.", {"exported": count, "path": args.export_to})
        view = await asyncio.to_thread(self.gateway.memory.explore, args.entity, depth=args.depth, include_history=args.include_history, limit=args.limit,
                                       scope=args.scope if args.scope is not None else self.gateway.scopes)
        if view is None:
            return result(f"No entity called {args.entity!r}. Call memory_explore with no entity to see the known ones.", {"entity": None})
        if args.entity is None:
            c = view["counts"]
            text = (f"Memories by status: {c['status'] or 'none'}\nActive by kind: {c['kind'] or 'none'}\nActive by scope: {c['scope'] or 'none'}\n"
                    f"Pinned: {view['pinned']} · Entities: {view['entities']} · Faded (a sweep would archive): {view['faded']}\nMost mentioned: "
                    + (", ".join(f"{e['name']} ({e['memories']})" for e in view["top_entities"]) or "none"))
            return result(text, view)
        text = f"{view['entity']}" + (f" (also known as {', '.join(view['aliases'])})" if view["aliases"] else "") + ":\n" + ("\n".join(line(m) for m in view["memories"]) or "(no memories)")
        if view["related"]:
            text += "\nConnected to: " + ", ".join(f"{r['name']} (shared {r['shared']}{'' if r['depth'] == 1 else f', {r['depth']} links away'})" for r in view["related"])
        return result(text, {**view, "memories": [m.to_dict() for m in view["memories"]]})
