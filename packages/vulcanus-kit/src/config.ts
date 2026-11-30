/** The router config: `{"mcpServers": {"name": {"command": ..., "args": [...], "env": {...}} | {"url": ..., "headers": {...}}}}`.
 *
 * Ported from packages/mcp-toolkit/src/mcp_toolkit/config.py, plus one optional field the
 * desktop writes: `catalog`, the path to a static catalog.json for this server.
 */
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";

const ServerSchema = z
  .object({
    name: z.string().default(""),
    command: z.string().nullish(),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
    url: z.string().nullish(),
    headers: z.record(z.string(), z.string()).default({}),
    disabled: z.boolean().default(false),
    enabled: z.boolean().default(true),
    catalog: z.string().nullish(),
  })
  .refine((v) => Boolean(v.command) !== Boolean(v.url), {
    message: "needs either 'command' (stdio) or 'url', not both and not neither",
  })
  // Servers that are neither enabled nor disabled stay disabled=false by default;
  // Python semantics: disabled or explicitly enabled: false are skipped.
  ;

const ConfigFileSchema = z.object({
  servers: z
    .record(z.string(), z.record(z.string(), z.unknown()))
    .optional(),
  mcpServers: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  mcp_servers: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});

export interface ServerConfig {
  name: string;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  headers: Record<string, string>;
  disabled: boolean;
  enabled: boolean;
  /** Static catalog.json path (absolute), or null when the server has to be reached. */
  catalog: string | null;
}

export async function loadServers(path: string): Promise<ServerConfig[]> {
  const raw = await readFile(path, "utf-8").catch((e) => {
    throw new Error(`${path}: ${e.message}`);
  });
  let file: z.infer<typeof ConfigFileSchema>;
  try {
    file = ConfigFileSchema.parse(JSON.parse(raw));
  } catch (e) {
    throw new Error(`${path}: ${(e as Error).message}`);
  }
  const rawServers = file.mcpServers ?? file.mcp_servers ?? file.servers;
  if (!rawServers || Object.keys(rawServers).length === 0) {
    throw new Error(`${path}: no servers found (expected a top-level "mcpServers" object)`);
  }
  const dir = dirname(path);
  const servers: ServerConfig[] = [];
  for (const [name, rawSpec] of Object.entries(rawServers)) {
    // Each server is called by its key, so errors can say which one is wrong.
    const spec = { ...rawSpec, name };
    const result = ServerSchema.safeParse(spec);
    if (!result.success) {
      const detail = result.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      throw new Error(`${path}: server ${JSON.stringify(name)}: ${detail}`);
    }
    const s = result.data;
    if (!s.enabled || s.disabled) continue;
    const catalog = s.catalog ? resolve(dir, s.catalog) : null;
    servers.push({
      name,
      command: s.command ?? null,
      args: s.args,
      env: s.env,
      url: s.url ?? null,
      headers: s.headers,
      disabled: s.disabled,
      enabled: s.enabled,
      catalog,
    });
  }
  return servers;
}
