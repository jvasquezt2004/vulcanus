import { z } from "zod";
import { defineTool } from "vulcanus-kit";
import { memoryToDict, type MemoryStore } from "../store";
import { line, result, withMemoryErrors } from "../shared";

export const RecallArgs = z.object({
  query: z.string().nullish(),
  scope: z.string().nullish(),
  kind: z.enum(["fact", "preference", "episode", "summary", "core"]).nullish(),
  entity: z.string().nullish(),
  as_of: z.string().nullish(),
  include_history: z.boolean().default(false),
  limit: z.number().int().min(1).max(30).default(8),
  hops: z.number().int().min(0).max(2).default(1),
  redact: z.boolean().default(false),
});

export function recallTool(store: MemoryStore, scopes: string[], redact?: (text: string) => Promise<string>) {
  return defineTool({
    name: "memory_recall",
    description:
      "Search long-term memory. Call it at the start of a task, and whenever the user refers to something from the past or to their own preferences, " +
      "people or projects. Matches by words and by meaning, and also returns related memories linked through shared entities (marked 'via'). " +
      "With no query it returns pinned and most important memories.",
    schema: RecallArgs,
    run: withMemoryErrors(async (args) => {
      const hits = await store.recall(args.query ?? null, {
        scope: args.scope ?? scopes,
        kind: args.kind ?? null,
        entity: args.entity ?? null,
        as_of: args.as_of ?? null,
        include_history: args.include_history,
        limit: args.limit,
        hops: args.hops,
      });
      if (!hits.length) {
        const hint = args.include_history ? "" : " (Try include_history=true to also search replaced or forgotten ones.)";
        return result("No memories match." + hint + " If the user is telling you something now that is worth keeping, save it with memory_remember.", { memories: [] });
      }
      const text = hits.map((h) => line(h.memory, h.via ? `  ← related via ${h.via}` : "")).join("\n");
      if (args.redact) {
        // One pass over everything, so [GIVEN_NAME_1] means the same person in every line; no structured copy that could leak the originals.
        if (!redact) {
          return result("Redaction is unavailable in the Bun memory port (opt-in neural redaction is Python-only). Call again with redact=false to see unredacted memories.", { memories: [] });
        }
        const redacted = await redact(text);
        return { content: [{ type: "text", text: redacted + "\n(personal data redacted)" }] };
      }
      return result(text, {
        memories: hits.map((h) => ({ ...memoryToDict(h.memory), score: h.score, via: h.via })),
      });
    }),
  });
}
