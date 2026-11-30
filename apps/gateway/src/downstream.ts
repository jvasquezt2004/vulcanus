/** One real MCP server behind the gateway: static catalog in, tools lazily spawned on first use.
 *
 * Ported from packages/mcp-toolkit/src/mcp_toolkit/downstream.py: `tools` is the last known tool list,
 * `refresh()` re-reads it (the toolkit catalog resource for toolkit servers, tools/list otherwise),
 * and `call()` routes the call — directly to a tool for ordinary servers, through the server's own
 * `call_tool` wrapper for toolkit servers.
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { loadStaticCatalog, type StaticCatalog, type ToolDefinition } from "vulcanus-kit";
import type { ServerConfig } from "vulcanus-kit";

export const CATALOG_URI = "mcp-toolkit://catalog";

export interface DownstreamOptions {
  /** Called when the server announces that its tool list changed. */
  onChange?: () => void;
  /** In seconds; only the connect + refresh round is bounded. Kept generous. */
  connectTimeoutMs?: number;
  log?: (message: string) => void;
}

/** A `text`-content result, in the shape MCP expects. */
export function textResult(text: string, isError = false) {
  return {
    content: [{ type: "text" as const, text }],
    isError: isError || undefined,
  };
}

export class Downstream {
  readonly name: string;
  readonly config: ServerConfig;
  private onChange?: () => void;
  private log: (message: string) => void;

  /** The static snapshot when the config points at a catalog file. Never refreshed in place. */
  staticCatalog: StaticCatalog | null = null;
  /** The last known tool list — the static snapshot or live-discovered tools. */
  tools: ToolDefinition[] = [];
  /** True when the server serves mcp-toolkit://catalog and answers `call_tool` (toolkit style). */
  usesCatalog = false;
  instructions: string | null = null;

  private client: Client | null = null;
  private subscription: { close(): Promise<void> } | null = null;
  private connected = false;
  private ready: Promise<void> | null = null;

  constructor(config: ServerConfig, options: DownstreamOptions = {}) {
    this.config = config;
    this.name = config.name;
    this.onChange = options.onChange;
    this.log = options.log ?? (() => {});
  }

  /** Load the static catalog file, if the config points at one. Returns false when no catalog is usable. */
  async loadStatic(): Promise<boolean> {
    if (!this.config.catalog) return false;
    try {
      return this.applyStatic(await loadStaticCatalog(this.config.catalog));
    } catch (e) {
      this.log(`static catalog for ${JSON.stringify(this.name)} unusable (${(e as Error).message}); falling back to live discovery`);
      this.staticCatalog = null;
      return false;
    }
  }

  /** Apply a static catalog snapshot (from the config file): a frozen snapshot, never refreshed in place. */
  applyStatic(catalog: StaticCatalog): boolean {
    if (!catalog || !Array.isArray(catalog.tools)) return false;
    this.staticCatalog = catalog;
    this.tools = catalog.tools;
    this.usesCatalog = catalog.usesCatalog;
    return true;
  }

  /** Apply a disk-cache snapshot: a startup fast-start, but the downstream still refreshes live. */
  applyCache(catalog: StaticCatalog): boolean {
    if (!catalog || !Array.isArray(catalog.tools)) return false;
    this.staticCatalog = null;
    this.tools = catalog.tools;
    this.usesCatalog = catalog.usesCatalog;
    return true;
  }

  /** A static catalog snapshot of this server's last known tools, for the disk cache. */
  asStaticCatalog(): StaticCatalog {
    return { usesCatalog: this.usesCatalog, tools: this.tools };
  }

  /** Spawn + connect now. Used for servers without a usable static catalog. */
  async connect(options: { silent?: boolean } = {}): Promise<boolean> {
    try {
      await this.ensureConnection();
      return true;
    } catch (e) {
      if (!options.silent) this.log(`cannot connect to MCP server ${JSON.stringify(this.name)}: ${(e as Error).message}`);
      this.tools = [];
      this.usesCatalog = false;
      return false;
    }
  }

  /** Spawn the server and connect, once. Safe to call concurrently. */
  async ensureConnection(): Promise<void> {
    if (this.connected) return;
    this.ready ??= this.spawn();
    try {
      await this.ready;
    } catch (e) {
      this.ready = null;
      throw e;
    }
  }

  private async spawn(): Promise<void> {
    const config = this.config;
    const client = new Client(
      { name: "vulcanus-gateway", version: "0.1.0" },
      { versionNegotiation: { mode: "auto" } },
    );
    client.setNotificationHandler("notifications/tools/list_changed", () => this.onChange?.());

    let transport: StdioClientTransport | StreamableHTTPClientTransport;
    if (config.command) {
      transport = new StdioClientTransport({
        command: config.command,
        args: config.args,
        env: config.env ?? {},
      });
    } else {
      transport = new StreamableHTTPClientTransport(new URL(config.url!), {
        requestInit: { headers: config.headers },
      });
    }

    await client.connect(transport);
    this.client = client;
    this.connected = true;
    this.instructions = client.getInstructions() ?? null;

    // Tools change is the only lifetime signal this gateway cares about. The legacy delivery
    // model fires the handler registered above; the modern stream delivers through it too.
    if (client.getProtocolEra() === "modern") {
      try {
        this.subscription = await client.listen({ toolsListChanged: true });
      } catch (e) {
        this.log(`${JSON.stringify(this.name)}: listen failed (${(e as Error).message}); change notifications may be missed`);
      }
    }

    if (this.staticCatalog) {
      // A static catalog is the authoritative snapshot; keep it untouched.
      return;
    }
    await this.refresh();
  }

  /** Re-read the tool list — the toolkit catalog resource if offered, otherwise tools/list (paginated). */
  async refresh(): Promise<void> {

    if (!this.client || this.staticCatalog) return;

    class MalformedCatalog extends Error {}
    let readResult;
    try {
      readResult = await this.client.readResource({ uri: CATALOG_URI });
    } catch {
      // No catalog resource — ordinary server path.
      readResult = undefined;
    }
    if (readResult !== undefined) {
      try {
        const contents = readResult.contents;
        const content = contents?.[0];
        if (!Array.isArray(contents) || contents.length !== 1 || !content || "blob" in content || typeof content.text !== "string") {
          throw new MalformedCatalog("catalog must contain one text resource");
        }
        const data = JSON.parse(content.text);
        if (!Array.isArray(data)) throw new MalformedCatalog("catalog must be a list");
        const tools = data.map((item) => this.validateCatalogTool(item));
        if (new Set(tools.map((t) => t.name)).size !== tools.length) {
          throw new MalformedCatalog("catalog contains duplicate tool names");
        }
        this.usesCatalog = true;
        this.tools = tools;
        return;
      } catch (e) {
        if (e instanceof MalformedCatalog) {
          // A malformed toolkit catalog must not expose the server's discovery wrappers as tools.
          this.log(`invalid toolkit catalog from ${JSON.stringify(this.name)}: ${e.message}`);
          this.usesCatalog = true;
          this.tools = [];
          return;
        }
        throw e;
      }
    }

    this.usesCatalog = false;
    const tools: ToolDefinition[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.client.listTools(cursor ? { cursor } : undefined);
      for (const tool of page.tools) {
        tools.push({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema as Record<string, unknown> | undefined,
          outputSchema: tool.outputSchema as Record<string, unknown> | undefined,
        });
      }
      cursor = page.nextCursor;
    } while (cursor);
    this.tools = tools;
  }

  private validateCatalogTool(item: unknown): ToolDefinition {
    if (!item || typeof item !== "object") throw new Error("catalog tool must be an object");
    const i = item as Record<string, unknown>;
    if (typeof i.name !== "string" || !i.name) throw new Error("catalog tool is missing a name");
    const inputSchema = (i.inputSchema ?? i.input_schema) as Record<string, unknown> | undefined;
    if (!inputSchema || typeof inputSchema !== "object" || Array.isArray(inputSchema)) {
      throw new Error("catalog tool is missing an inputSchema object");
    }
    return {
      name: i.name,
      description: typeof i.description === "string" ? i.description : undefined,
      inputSchema,
      outputSchema: ((i.outputSchema ?? i.output_schema) as Record<string, unknown> | undefined) ?? undefined,
    };
  }

  /** Call a tool on this server. The MCP result passes through to the agent unchanged. */
  async call(tool: string, args: Record<string, unknown>): Promise<unknown> {
    try {
      await this.ensureConnection();
      if (!this.client) throw new Error(`MCP server ${JSON.stringify(this.name)} is not connected`);
      if (this.usesCatalog) {
        return await this.client.callTool({ name: "call_tool", arguments: { name: tool, arguments: args } });
      }
      return await this.client.callTool({ name: tool, arguments: args });
    } catch (e) {
      return textResult(`${tool} failed: ${(e as Error).message}`, true);
    }
  }

  /** Disconnect and stop the server. */
  async close(): Promise<void> {
    if (this.subscription) await this.subscription.close().catch(() => {});
    this.subscription = null;
    const client = this.client;
    this.client = null;
    this.connected = false;
    this.ready = null;
    if (client) await client.close().catch(() => {});
  }
}
