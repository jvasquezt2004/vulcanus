/** Static catalog.json: the snapshot of a server's catalog resource, read without spawning the server.
 *
 * The file may be:
 *  - a bare array of MCP tool definitions (`{name, description?, inputSchema, outputSchema?}`) — the server
 *    is called directly; or
 *  - an envelope `{"version": 1, "usesCatalog": true, "tools": [...]}` — the server serves
 *    `mcp-toolkit://catalog` + `call_tool` (any toolkit-based server), so calls go through its `call_tool` wrapper.
 *
 * The tool names are exactly what the server exposes (already namespaced, e.g. `vulcanus__transcribe_audio`);
 * the gateway namespaces them with the configured server key exactly as the live path does.
 */
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { ToolDefinition } from "./catalog.ts";

const ToolSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()),
  outputSchema: z.record(z.string(), z.unknown()).optional(),
});

const ArraySchema = z.array(ToolSchema);
const EnvelopeSchema = z.object({
  version: z.literal(1),
  usesCatalog: z.boolean().optional().default(true),
  tools: z.array(ToolSchema),
});

export interface StaticCatalog {
  /** True when the server exposes the toolkit catalog resource and answers `call_tool`. */
  usesCatalog: boolean;
  tools: ToolDefinition[];
}

export async function loadStaticCatalog(path: string): Promise<StaticCatalog> {
  let raw: string;
  try {
    raw = await readFile(path, "utf-8");
  } catch (e) {
    throw new Error(`${path}: ${(e as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`${path}: invalid JSON: ${(e as Error).message}`);
  }
  // Bare array: treat as direct (non-toolkit) server.
  if (Array.isArray(parsed)) {
    const result = ArraySchema.safeParse(parsed);
    if (!result.success) {
      throw new Error(`${path}: ${result.error.issues[0]?.message ?? "invalid catalog"}`);
    }
    const names = result.data.map((t) => t.name);
    if (new Set(names).size !== names.length) {
      throw new Error(`${path}: catalog contains duplicate tool names`);
    }
    return { usesCatalog: false, tools: result.data };
  }
  const result = EnvelopeSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`${path}: ${result.error.issues[0]?.message ?? "invalid catalog"}`);
  }
  const names = result.data.tools.map((t) => t.name);
  if (new Set(names).size !== names.length) {
    throw new Error(`${path}: catalog contains duplicate tool names`);
  }
  return { usesCatalog: result.data.usesCatalog, tools: result.data.tools };
}
