import asyncio
from typing import Literal

import mcp.types as types
from pydantic import BaseModel, Field, model_validator

from vulcanus.mcp.gateway import SessionState
from vulcanus.mcp.global_tool import GlobalTool

from .shared import memory_errors, result


class EntityArgs(BaseModel):
    action: Literal["alias", "rename", "merge"] = Field(
        description="alias: give the entity another name; rename: change its display name (the old one keeps working); "
        "merge: two entities are the same thing, combine them")
    entity: str = Field(description="The entity to act on, by any of its names")
    alias: str | None = Field(None, description="alias: the other name, e.g. 'Ana G.' for 'Ana'")
    new_name: str | None = Field(None, description="rename: the new display name")
    into: str | None = Field(None, description="merge: the entity that stays; `entity` disappears into it (its name becomes an alias)")

    @model_validator(mode="after")
    def _needs_its_part(self):
        needed = {"alias": self.alias, "rename": self.new_name, "merge": self.into}[self.action]
        if not needed:
            raise ValueError(f"{self.action} needs {dict(alias='alias', rename='new_name', merge='into')[self.action]}")
        return self


class EntityTool(GlobalTool[EntityArgs]):
    name = "memory_entity"
    description = (
        "Keep the people, places and things memories are linked to tidy. Use it when you notice one thing under two names ('Ana' and 'Ana G.' or "
        "'Anna'): alias adds a name, merge combines two entities so their memories are linked together, rename changes how one is displayed."
    )

    @memory_errors
    async def run(self, st: SessionState, args: EntityArgs) -> types.CallToolResult:
        store = self.gateway.memory
        if args.action == "alias":
            done = await asyncio.to_thread(store.add_alias, args.entity, args.alias)
        elif args.action == "rename":
            done = await asyncio.to_thread(store.rename_entity, args.entity, args.new_name)
        else:
            done = await asyncio.to_thread(store.merge_entities, args.entity, into=args.into)
        names = f" (also known as {', '.join(done['aliases'])})" if done["aliases"] else ""
        return result(f"{done['entity']}{names}: {done['memories']} linked memories.", done)
