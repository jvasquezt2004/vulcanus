import { z } from "zod";
import { defineTool, textResult } from "vulcanus-kit";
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

export function recallTool(store: MemoryStore, scopes: string[], redact?: (texts: string[]) => Promise<string[]>) {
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
      if (args.redact) {
        // A person can appear in a memory's text, its entities and the entity linking it ("via"). Each piece is
        // redacted on its own (the model is most accurate on clean text), with placeholders shared across the
        // answer, so [GIVEN_NAME_1] means the same person in every line. No structured copy that could leak the originals.
        const pieces = [...new Set(hits.flatMap((h) => [h.memory.text, ...h.memory.entities, ...(h.via ? [h.via] : [])]))];
        let clean: Map<string, string>;
        try {
          if (!redact) throw new Error("no redaction model is configured");
          const redacted = await redact(pieces);
          clean = new Map(pieces.map((p, i) => [p, redacted[i]!]));
        } catch (e) {
          return textResult(`Redaction is unavailable: ${e instanceof Error ? e.message : String(e)}. Nothing was returned.`, true);
        }
        const hidden = (value: string) => clean.get(value) ?? value;
        const text = hits
          .map((h) =>
            line({ ...h.memory, text: hidden(h.memory.text), entities: h.memory.entities.map(hidden) }, h.via ? `  ← related via ${hidden(h.via)}` : ""),
          )
          .join("\n");
        return { content: [{ type: "text", text: text + "\n(personal data redacted)" }] };
      }
      const text = hits.map((h) => line(h.memory, h.via ? `  ← related via ${h.via}` : "")).join("\n");
      return result(text, {
        memories: hits.map((h) => ({ ...memoryToDict(h.memory), score: h.score, via: h.via })),
      });
    }),
  });
}
