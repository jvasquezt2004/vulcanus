import { z } from "zod";
import { defineTool } from "vulcanus-kit";
import type { MemoryStore } from "../store";
import { result, withMemoryErrors } from "../shared";

export const EntityArgs = z
  .object({
    action: z.enum(["alias", "rename", "merge"]),
    entity: z.string().min(1),
    alias: z.string().nullish(),
    new_name: z.string().nullish(),
    into: z.string().nullish(),
  })
  .refine(
    (v) => {
      if (v.action === "alias") return Boolean(v.alias);
      if (v.action === "rename") return Boolean(v.new_name);
      return Boolean(v.into);
    },
    { message: "action needs a matching argument" },
  );

export function entityTool(store: MemoryStore) {
  return defineTool({
    name: "memory_entity",
    description:
      "Keep the people, places and things memories are linked to tidy. Use it when you notice one thing under two names ('Ana' and 'Ana G.' or " +
      "'Anna'): alias adds a name, merge combines two entities so their memories are linked together, rename changes how one is displayed.",
    schema: EntityArgs,
    run: withMemoryErrors(async (args) => {
      let done: { entity: string; aliases: string[]; memories: number };
      if (args.action === "alias") done = store.addAlias(args.entity, args.alias!);
      else if (args.action === "rename") done = store.renameEntity(args.entity, args.new_name!);
      else done = store.mergeEntities(args.entity, args.into!);
      const names = done.aliases.length ? ` (also known as ${done.aliases.join(", ")})` : "";
      return result(`${done.entity}${names}: ${done.memories} linked memories.`, done);
    }),
  });
}
