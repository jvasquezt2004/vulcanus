import { z } from "zod";
import { defineTool } from "vulcanus-kit";
import { memoryToDict, type MemoryStore } from "../store";
import { line, pythonDict, result, withMemoryErrors } from "../shared";

export const ExploreArgs = z.object({
  entity: z.string().nullish(),
  scope: z.string().nullish(),
  depth: z.number().int().min(1).max(3).default(1),
  include_history: z.boolean().default(false),
  limit: z.number().int().min(1).max(100).default(20),
  export_to: z.string().nullish(),
});

export function exploreTool(store: MemoryStore, scopes: string[]) {
  return defineTool({
    name: "memory_explore",
    description:
      "Look at the memory's structure instead of searching it. With an entity: everything known about it, the entities connected to it, and with " +
      "include_history its timeline of changes. With none: how many memories there are by status, kind and scope, how many have faded, and the " +
      "most-mentioned entities. With export_to: back up the whole memory to a JSON file.",
    schema: ExploreArgs,
    run: withMemoryErrors(async (args) => {
      if (args.export_to) {
        const count = store.exportToFile(args.export_to);
        return result(`Exported ${count} memories to ${args.export_to}.`, { exported: count, path: args.export_to });
      }
      const view = store.explore(args.entity ?? null, {
        depth: args.depth,
        include_history: args.include_history,
        limit: args.limit,
        scope: args.scope ?? scopes,
      });
      if (view === null) {
        return result(`No entity called ${JSON.stringify(args.entity)}. Call memory_explore with no entity to see the known ones.`, { entity: null });
      }
      if (!args.entity) {
        const counts = view.counts as { status: Record<string, number>; kind: Record<string, number>; scope: Record<string, number> };
        const text =
          `Memories by status: ${Object.keys(counts.status).length ? pythonDict(counts.status) : "none"}\n` +
          `Active by kind: ${Object.keys(counts.kind).length ? pythonDict(counts.kind) : "none"}\n` +
          `Active by scope: ${Object.keys(counts.scope).length ? pythonDict(counts.scope) : "none"}\n` +
          `Pinned: ${view.pinned} · Entities: ${view.entities} · Faded (a sweep would archive): ${view.faded}\nMost mentioned: ` +
          ((view.top_entities as { name: string; memories: number }[]).map((e) => `${e.name} (${e.memories})`).join(", ") || "none");
        return result(text, view as Record<string, unknown>);
      }
      const memories = view.memories as import("../store").Memory[];
      const related = view.related as { name: string; shared: number; depth: number }[];
      const text =
        `${view.entity}` +
        ((view.aliases as string[]).length ? ` (also known as ${(view.aliases as string[]).join(", ")})` : "") +
        ":\n" +
        (memories.map((m) => line(m)).join("\n") || "(no memories)");
      if (related.length) {
        const tail = related
          .map((r) => `${r.name} (shared ${r.shared}${r.depth === 1 ? "" : `, ${r.depth} links away`})`)
          .join(", ");
        const joined = `${text}\nConnected to: ${tail}`;
        return result(joined, { ...view, memories: memories.map(memoryToDict) } as Record<string, unknown>);
      }
      return result(text, { ...view, memories: memories.map(memoryToDict) } as Record<string, unknown>);
    }),
  });
}
