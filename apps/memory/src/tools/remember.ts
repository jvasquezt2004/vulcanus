import { z } from "zod";
import { defineTool } from "vulcanus-kit";
import type { MemoryStore } from "../store";
import { line, result, withMemoryErrors } from "../shared";

export const RememberArgs = z.object({
  text: z.string().min(1, "One self-contained statement"),
  kind: z.enum(["fact", "preference", "episode", "summary", "core"]).default("fact"),
  scope: z.string().nullish(),
  entities: z.array(z.string()).default([]),
  importance: z.number().min(0).max(1).default(0.5),
  confidence: z.number().min(0).max(1).default(1.0),
  pinned: z.boolean().default(false),
  source: z.string().nullish(),
  valid_from: z.string().nullish(),
});

export function rememberTool(store: MemoryStore, scopes: string[], projectScope: string | null) {
  return defineTool({
    name: "memory_remember",
    description:
      "Save a durable fact, preference or event to long-term memory (kept between conversations). Save things worth knowing next time, not chatter. " +
      "Write each memory as a full sentence and list the entities it is about. If similar memories already exist they are returned: when the new " +
      "statement replaces or contradicts one, call memory_update on it instead of keeping both. Passwords, keys and tokens are refused: never try to store them.",
    schema: RememberArgs,
    run: withMemoryErrors(async (args) => {
      const scope = args.scope ?? (projectScope ?? "user");
      const done = await store.remember(args.text, {
        kind: args.kind,
        scope,
        entities: args.entities,
        importance: args.importance,
        confidence: args.confidence,
        pinned: args.pinned,
        source: args.source ?? null,
        valid_from: args.valid_from ?? null,
      });
      const m = done.memory;
      if (!done.created) {
        return result(`Already remembered as #${m.id} (links merged): ${line(m)}`, { id: m.id, created: false });
      }
      let text = `Saved: ${line(m)}`;
      if (done.similar.length) {
        text +=
          `\nClose to what you already know. If #${m.id} replaces or contradicts one of these, call memory_update(id=<old id>, by=${m.id}) so the old ` +
          "one stays in history as superseded; if both are true, ignore this:\n" +
          done.similar.map((s) => `- ${line(s.memory)}  [similarity ${s.similarity}]`).join("\n");
      }
      return result(text, { id: m.id, created: true, similar: done.similar.map((s) => ({ id: s.memory.id, similarity: s.similarity })) });
    }),
  });
}
