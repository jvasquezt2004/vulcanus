import { z } from "zod";
import { defineTool } from "vulcanus-kit";
import { memoryToDict, type MemoryStore } from "../store";
import { line, result, withMemoryErrors } from "../shared";

export const UpdateArgs = z.object({
  id: z.number().int(),
  action: z.enum(["supersede", "edit", "restore"]).default("supersede"),
  text: z.string().nullish(),
  by: z.number().int().nullish(),
  importance: z.number().min(0).max(1).nullish(),
  confidence: z.number().min(0).max(1).nullish(),
  pinned: z.boolean().nullish(),
  entities: z.array(z.string()).nullish(),
  valid_from: z.string().nullish(),
});

export function updateTool(store: MemoryStore) {
  return defineTool({
    name: "memory_update",
    description:
      "Change a memory. When a fact changes ('Ana moved to Munich'), supersede the old one: the new version becomes current and the old one stays in history, so nothing is lost and past questions still work. Use edit only for corrections that do not change what is true.",
    schema: UpdateArgs,
    run: withMemoryErrors(async (args) => {
      const { id, ...rest } = args;
      const done = await store.update(id, rest);
      let text = `Now current: ${line(done.memory)}`;
      if (done.previous) text += `\nReplaced (kept in history): ${line(done.previous)}`;
      return result(text, { memory: memoryToDict(done.memory), previous: done.previous ? memoryToDict(done.previous) : null });
    }),
  });
}
