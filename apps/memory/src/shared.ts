/** What the memory tools have in common: memory errors become tool errors, memories are written the same way everywhere. Ported from tools/shared.py. */
import type { ToolResult } from "vulcanus-kit";
import { textResult } from "vulcanus-kit";
import { iso, MemoryStoreError, type Memory } from "./store";

export type WiredRun<Args> = (args: Args) => Promise<ToolResult> | ToolResult;

/** A request the memory refuses ("memory 7 not found", "purge needs confirm") reaches the agent as a tool error with the reason. */
export function withMemoryErrors<Args>(run: WiredRun<Args>): WiredRun<Args> {
  return async (args: Args) => {
    try {
      return await run(args);
    } catch (e) {
      if (e instanceof MemoryStoreError) return textResult(e.message, true);
      throw e;
    }
  };
}

export function result(text: string, data: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text }], structuredContent: data };
}

export function day(t: number | null | undefined): string {
  return (iso(t) ?? "").slice(0, 10);
}

/** Python's "{x:g}" (6 significant digits, no trailing zeros). */
export function fmtG(x: number): string {
  if (!isFinite(x)) return String(x);
  if (x === 0) return "0";
  const abs = Math.abs(x);
  if (abs >= 1e-4 && abs < 1e21) {
    return x.toPrecision(6).replace(/\.?0+$/, "");
  }
  return x.toExponential().replace(/(\.?\d*?)0+e/, "$1e").replace(/\.e/, "e");
}

/** A stored sentence as a single printable line: nothing in it can start a new paragraph, a new "role" or an escape sequence. */
export function oneLine(text: string, limit = 240): string {
  const clean = text
    .split("")
    .map((c) => {
      const code = c.codePointAt(0)!;
      return code >= 0x20 && !/^\s$/.test(c) && !/[\u007f-\u009f]/.test(c) ? c : " ";
    })
    .join("")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
  return clean.length <= limit ? clean : clean.slice(0, limit - 3).trimEnd() + "...";
}

/** #12 [fact/user] Ana lives in Berlin  (Ana, Berlin · importance 0.8 · pinned · since 2026-11-06) */
export function line(m: Memory, extra = ""): string {
  const notes: string[] = [];
  if (m.entities.length) notes.push(m.entities.join(", "));
  if (m.importance !== 0.5) notes.push(`importance ${fmtG(m.importance)}`);
  if (m.confidence !== 1.0) notes.push(`confidence ${fmtG(m.confidence)}`);
  if (m.pinned) notes.push("pinned");
  if (m.status !== "active") {
    notes.push(m.valid_to ? `${m.status} ${day(m.valid_to)}`.trim() : m.status);
  }
  notes.push(`since ${day(m.valid_from)}`);
  return `#${m.id} [${m.kind}/${m.scope}] ${m.text}  (${notes.join(" · ")})${extra}`;
}

/** Python's str() of a small dict: {'a': 1, 'b': 'x'}. Only used for non-empty 4-field views. */
export function pythonDict(obj: Record<string, unknown>): string {
  const entries = Object.entries(obj);
  if (!entries.length) return "{}";
  return `{${entries.map(([k, v]) => `'${k}': ${typeof v === "string" ? `'${v}'` : v}`).join(", ")}}`;
}
