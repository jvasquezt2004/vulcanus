/** Tool-result shapes and the invalid-arguments boundary.
 *
 * Ported from the retired Python memory-mcp (gateway.py + global_tool.py): the same wording,
 * so an agent sees the same error message whether the server is Python or Bun.
 */
import { z } from "zod";

export interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

/** The same shape as Python's `text_result`: one text block, no structured content. */
export function textResult(text: string, isError = false): ToolResult {
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

/** One text line plus structured content for the caller (the memory tools' `result(...)`). */
export function structuredResult(text: string, data: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text }], structuredContent: data };
}

/** `Invalid arguments for <tool>: <loc>: <msg>; <loc>: <msg>` — the Python boundary, verbatim. */
export function invalidArguments(tool: string, error: z.ZodError): ToolResult {
  const problems = error.issues
    .map((issue) => `${issue.path.map(String).join(".") || "arguments"}: ${issue.message}`)
    .join("; ");
  return textResult(`Invalid arguments for ${tool}: ${problems}`, true);
}
