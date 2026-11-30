import { z } from "zod";
import { defineTool } from "vulcanus-kit";
import { memoryToDict, type MemoryStore } from "../store";
import { line, result, withMemoryErrors } from "../shared";

export const ConsolidateArgs = z
  .object({
    action: z.enum(["propose", "commit"]),
    scope: z.string().nullish(),
    group_by: z.enum(["similarity", "entity"]).default("similarity"),
    min_size: z.number().int().min(2).default(2),
    limit: z.number().int().min(1).max(20).default(5),
    source_ids: z.array(z.number().int()).nullish(),
    summary: z.string().nullish(),
    importance: z.number().min(0).max(1).nullish(),
  })
  .refine((v) => v.action === "propose" || (v.source_ids && v.source_ids.length > 0 && v.summary && v.summary.trim()), {
    message: "commit needs source_ids and summary",
  });

export function consolidateTool(store: MemoryStore, scopes: string[]) {
  return defineTool({
    name: "memory_consolidate",
    description:
      "Compress memory. Step 1, action=propose: get groups of redundant or related memories. Step 2, write ONE summary per group yourself and " +
      "action=commit it with the group's ids: the summary becomes a memory and the originals are archived (recoverable, and linked as its sources). " +
      "Run it when recall returns many overlapping memories.",
    schema: ConsolidateArgs,
    run: withMemoryErrors(async (args) => {
      if (args.action === "propose") {
        const clusters = await store.proposeConsolidation({
          scope: args.scope ?? scopes,
          group_by: args.group_by,
          min_size: args.min_size,
          limit: args.limit,
        });
        if (!clusters.length) return result("Nothing worth consolidating.", { clusters: [] });
        const text =
          clusters.map((c, i) => `Group ${i + 1} - ${c.reason}:\n${c.memories.map((m) => line(m)).join("\n")}`).join("\n\n") +
          "\n\nFor each group worth merging, write one summary and call memory_consolidate(action='commit', source_ids=[...], summary='...').";
        return result(text, { clusters: clusters.map((c) => ({ ids: c.memories.map((m) => m.id), entities: c.entities, reason: c.reason })) });
      }
      const summary = await store.commitConsolidation(args.source_ids!, args.summary!, { importance: args.importance ?? undefined });
      return result(
        `Stored: ${line(summary)}\nArchived ${args.source_ids!.length} source memories (memory_update restore brings one back).`,
        { summary: memoryToDict(summary), sources: args.source_ids },
      );
    }),
  });
}
