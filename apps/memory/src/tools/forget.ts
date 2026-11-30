import { z } from "zod";
import { defineTool } from "vulcanus-kit";
import { SWEEP_THRESHOLD, type MemoryStore } from "../store";
import { line, result, withMemoryErrors } from "../shared";

export const ForgetArgs = z.object({
  ids: z.array(z.number().int()).nullish(),
  query: z.string().nullish(),
  mode: z.enum(["invalidate", "purge", "sweep"]).default("invalidate"),
  scope: z.string().nullish(),
  confirm: z.boolean().default(false),
  threshold: z.number().min(0).max(1).default(SWEEP_THRESHOLD),
  limit: z.number().int().min(1).max(50).default(10),
});

export function forgetTool(store: MemoryStore, scopes: string[]) {
  return defineTool({
    name: "memory_forget",
    description:
      "Forget memories: retract something wrong or outdated (invalidate, reversible), erase it for good (purge), or let old unused memories fade (sweep). " +
      "Purge, sweep and forgetting by query only show a preview until confirm=true: show the preview to the user and get their agreement first.",
    schema: ForgetArgs,
    run: withMemoryErrors(async (args) => {
      const needsScope = (args.ids === null || args.ids === undefined) || args.mode === "sweep";
      const done = await store.forget({
        ids: args.ids ?? null,
        query: args.query ?? null,
        mode: args.mode,
        scope: args.scope ?? (needsScope ? scopes : null),
        confirm: args.confirm,
        threshold: args.threshold,
        limit: args.limit,
      });
      const lines = done.memories.map((m) => line(m)).join("\n");
      const notes: string[] = [];
      if (done.missing.length) notes.push(`Not found: ${done.missing.map((i) => `#${i}`).join(", ")}.`);
      if (done.skipped.length) notes.push(`Skipped (not active): ${done.skipped.map((i) => `#${i}`).join(", ")}.`);
      if (!done.memories.length) {
        const text = "Nothing to forget. " + notes.join(" ");
        return result(text.trim(), {
          mode: done.mode,
          applied: done.applied,
          needs_confirmation: done.needs_confirmation,
          ids: [],
          missing: done.missing,
          skipped: done.skipped,
        });
      }
      let text: string;
      if (done.applied) {
        const verb = { invalidate: "Invalidated (kept in history)", purge: "Erased for good", sweep: "Archived" }[done.mode] ?? "Archived";
        text = `${verb}:\n${lines}\n` + notes.join(" ");
      } else {
        const what = { invalidate: "invalidate", purge: "ERASE FOR GOOD", sweep: "archive" }[done.mode] ?? "invalidate";
        text =
          `Nothing changed yet. This would ${what} ${done.memories.length} memories:\n${lines}\n` +
          `Show this to the user; if they agree, call memory_forget again with the same arguments and confirm=true. ` +
          notes.join(" ");
      }
      return result(text.trim(), {
        mode: done.mode,
        applied: done.applied,
        needs_confirmation: done.needs_confirmation,
        ids: done.memories.map((m) => m.id),
        missing: done.missing,
        skipped: done.skipped,
      });
    }),
  });
}
