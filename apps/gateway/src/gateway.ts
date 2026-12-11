/** The search gateway: indexes every discovered server's tools, searches them, and routes calls.
 *
 * Ported from packages/mcp-toolkit/src/mcp_toolkit/gateway.py and tools/base/*.py: the same session
 * mechanics (legacy connections get an LRU window of loaded tools in tools/list; modern connections get a
 * flat list), the same instructions text, the same descriptions, JSON schemas and "how" footer text.
 */
import { z } from "zod";
import { Catalog, HybridSearch } from "vulcanus-kit";
import type { Embedder, ToolDefinition } from "vulcanus-kit";
import { Downstream, textResult } from "./downstream.ts";

export const SEARCH = "search_tools";
export const CALL = "call_tool";
export const MAX_TOP_K = 10;

export interface GatewaySettings {
  /** both = hybrid, dynamic = legacy in-window tools, proxy = modern call_tool-only */
  mode: "both" | "dynamic" | "proxy";
  /** How many results search_tools returns by default (capped at 10). */
  topK: number;
  /** Max tools in the legacy in-window catalogue before LRU eviction. */
  maxLoaded: number;
  /** Use embeddings for semantic scoring (step 4; BM25-only for now). */
  useEmbeddings: boolean;
  /** Loads the embedding model; passed to the search engine. Omit for BM25-only. */
  deps?: { loadEmbedder: () => Promise<Embedder | null> };
  /** Called after the legacy window changed. The bootstrap wires this to the server. */
  notify?: () => void;
  log?: (message: string) => void;
}

export const SEARCH_DESCRIPTION =
  "Find the tools you need. Most tools of this server are hidden to save context: BEFORE using a tool that is not in your tool list, call search_tools with the user's request in their own words (the whole request, every part of it, not just keywords). It returns the matching tools with their parameters. Call it again whenever you need a capability you do not have.";
export const CALL_DESCRIPTION = "Run a tool that search_tools returned. Use it when that tool is not in your own tool list.";

const SEARCH_TOOLS_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    query: {
      type: "string",
      minLength: 1,
      description: "What the user wants done, in natural language",
      title: "Query",
    },
    max_results: {
      anyOf: [{ type: "integer" }, { type: "null" }],
      default: null,
      description: "How many tools to return at most (default: the gateway's --top-k)",
      title: "Max Results",
    },
  },
  required: ["query"],
  title: "SearchArgs",
};

const CALL_TOOL_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "Exact tool name from search_tools",
      title: "Name",
    },
    arguments: {
      additionalProperties: true,
      description: "Arguments as described by search_tools",
      title: "Arguments",
      type: "object",
    },
  },
  required: ["name"],
  title: "CallArgs",
};

const SearchArgs = z.object({
  query: z.string().min(1),
  max_results: z.number().int().nullish(),
});
const CallArgs = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

function problems(tool: string, issues: { path: PropertyKey[]; message: string }[]): string {
  return `Invalid arguments for ${tool}: ${issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; ")}`;
}

export class Gateway {
  readonly settings: GatewaySettings;
  readonly downstreams: Downstream[];
  private catalog: Catalog;
  private engine: HybridSearch;
  private byServer: Map<string, Downstream>;
  /** Legacy-session loaded window: one shared object for all legacy connections (same as Python). */
  private _loaded = new Map<string, number>();
  private _clock = 0;
  private log: (message: string) => void;

  constructor(settings: GatewaySettings, downstreams: Downstream[]) {
    if (!downstreams.length) throw new Error("vulcanus-gateway needs at least one configured server");
    this.settings = settings;
    this.downstreams = downstreams;
    this.log = settings.log ?? (() => {});
    this.catalog = new Catalog(downstreams);
    this.engine = this.buildEngine();
    this.byServer = new Map(downstreams.map((d) => [d.name, d]));
  }

  /** The instructions the server sends at initialize (the same words as the Python toolkit's servers). */
  get instructions(): string {
    return "Most tools are hidden. Before writing code or a script for a task, call search_tools with the user's request: a tool may already do it. Run what it finds, and write your own code only when nothing fits.";
  }

  rebuild(): void {
    this.catalog = new Catalog(this.downstreams);
    this.byServer = new Map(this.downstreams.map((d) => [d.name, d]));
    const searched = this.engine?.warming ?? false;
    this.engine = this.buildEngine();
    if (searched) this.engine.warm();
    for (const name of [...this._loaded.keys()]) {
      if (!this.catalog.byName.has(name)) this._loaded.delete(name);
    }
  }

  /** Called when the catalog changes (used by `on_downstream_change`). */
  private buildEngine(): HybridSearch {
    return new HybridSearch(
      this.catalog.entries.map((e) => e.text),
      this.settings.useEmbeddings,
      this.catalog.entries.map((e) => e.summary),
      this.settings.deps,
    );
  }

  get catalogEntry(): Catalog {
    return this.catalog;
  }

  /** Start loading the embeddings model in the background (called on server start / tools/list). */
  warmEngine(): void {
    this.engine.warm();
  }

  /** Resolves once the background embedding load finishes (used by tests). */
  async waitForLoad(): Promise<void> {
    return this.engine.waitForLoad();
  }

  /** A downstream announces a change: re-read its tools, re-index, and tell agents the list moved. */
  async handleDownstreamChange(downstream: Downstream): Promise<void> {
    const before = this.catalog.entries.map((e) => JSON.stringify(e.exposed())).join("|");
    await downstream.refresh();
    this.rebuild();
    const after = this.catalog.entries.map((e) => JSON.stringify(e.exposed())).join("|");
    if (before !== after) this.settings.notify?.();
  }

  private _closing = false;
  /** Close every downstream connection once. Idempotent. */
  async closeAll(): Promise<void> {
    if (this._closing) return;
    this._closing = true;
    await Promise.allSettled(this.downstreams.map((d) => d.close()));
  }

  // -- tools/list ──────────────────────────────────────────────────────────────

  visible(modern: boolean): ToolDefinition[] {
    const tools: ToolDefinition[] = [this.searchDef(), this.callDef()];
    if (!modern && this.settings.mode !== "proxy") {
      for (const name of this._loaded.keys()) {
        const idx = this.catalog.byName.get(name);
        if (idx !== undefined) tools.push(this.catalog.entries[idx]!.exposed());
      }
    }
    return tools;
  }

  searchDef(): ToolDefinition {
    return {
      name: SEARCH,
      description: `${SEARCH_DESCRIPTION}\n${this.catalog.indexText(this.downstreams)}`,
      inputSchema: SEARCH_TOOLS_SCHEMA,
    };
  }

  callDef(): ToolDefinition {
    return {
      name: CALL,
      description: CALL_DESCRIPTION,
      inputSchema: CALL_TOOL_SCHEMA,
    };
  }

  get searchToolDescription(): string {
    return this.searchDef().description ?? "";
  }

  // -- calls ───────────────────────────────────────────────────────────────────

  /** Route tools/call for the legacy window + globals; catalog lookup for the rest. */
  async handleCall(name: string, args: Record<string, unknown>, modern: boolean): Promise<unknown> {
    if (name === SEARCH) {
      const parsed = SearchArgs.safeParse(args);
      if (!parsed.success) return textResult(problems(SEARCH, parsed.error.issues), true);
      return this.searchTools(parsed.data.query, parsed.data.max_results ?? undefined, modern);
    }
    if (name === CALL) {
      const parsed = CallArgs.safeParse(args);
      if (!parsed.success) return textResult(problems(CALL, parsed.error.issues), true);
      return this.runCatalog(parsed.data.name, parsed.data.arguments, modern);
    }
    if (modern || this.settings.mode === "proxy" || !this._loaded.has(name)) {
      return textResult(`Tool '${name}' is not in your tool list. Use ${CALL} with its exact name and arguments.`, true);
    }
    return this.runCatalog(name, args, modern);
  }

  private async runCatalog(name: string, args: Record<string, unknown>, modern: boolean): Promise<unknown> {
    const index = this.catalog.byName.get(name);
    if (index === undefined) {
      const own = name.split("__").pop()!;
      if (own !== CALL && (own === SEARCH || own === "search_tools")) {
        // Always-visible gateway tools are not in the catalog.
        return this.handleCall(own, args, modern);
      }
      return textResult(`Unknown tool '${name}'. Use ${SEARCH} to find the right name.`, true);
    }
    const entry = this.catalog.entries[index]!;
    if (!modern && this._loaded.has(name)) this.touch(name);
    const downstream = this.byServer.get(entry.server);
    if (!downstream) return textResult(`Unknown tool '${name}'. Use ${SEARCH} to find the right name.`, true);
    return downstream.call(entry.tool.name, this.coerce(entry, args));
  }

  // -- search ──────────────────────────────────────────────────────────────────

  private async searchTools(query: string, maxResults: number | null | undefined, modern: boolean): Promise<unknown> {
    const k = Math.max(1, Math.min(maxResults ?? this.settings.topK, MAX_TOP_K));
    const hits = await this.engine.search(query, k);
    const found = hits
      .map(([j]) => this.catalog.entries[j]!)
      .filter((e) => this.catalog.byName.has(e.name));
    if (!modern && this.settings.mode !== "proxy" && this.load(found.map((e) => e.name))) {
      this.settings.notify?.();
    }
    if (!found.length) {
      return textResult("No hidden tool matches that request. Try different words, or tell the user it cannot be done with the available tools.");
    }
    const text = found.map((e) => this.describe(e)).join("\n");
    if (modern || this.settings.mode === "proxy") {
      return textResult(`${text}\n\nRun these tools with ${CALL}(name, arguments); they are not in your tool list.`);
    }
    const direct = found.filter((e) => this._loaded.has(e.name)).map((e) => e.name);
    const proxy = found.filter((e) => !this._loaded.has(e.name)).map((e) => e.name);
    const how =
      `Available directly in your tool list: ${direct.join(", ") || "none"}. ` +
      `Not in your tool list; use ${CALL}(name, arguments): ${proxy.join(", ") || "none"}. ` +
      `You can also use ${CALL} for any result.`;
    return textResult(`${text}\n\n${how}`);
  }

  private describe(entry: Catalog["entries"][number]): string {
    const params =
      entry.params.map(([n, t, d, req]) => `${n} (${t}${req ? ", required" : ""})${d ? `: ${d}` : ""}`).join("; ") ||
      "no parameters";
    return `- ${entry.name}: ${entry.description || entry.short}\n    parameters: ${params}`;
  }

  // -- window state ────────────────────────────────────────────────────────────

  private touch(name: string): void {
    this._clock += 1;
    this._loaded.set(name, this._clock);
  }

  /** Load names into the legacy window (highest-ranked first); returns true only when the list changed. */
  private load(names: string[]): boolean {
    const before = [...this._loaded.keys()];
    for (const name of [...names].reverse()) this.touch(name);
    while (this._loaded.size > this.settings.maxLoaded) {
      let oldestName = "";
      let oldestClock = Infinity;
      for (const [n, clock] of this._loaded) {
        if (clock < oldestClock) {
          oldestClock = clock;
          oldestName = n;
        }
      }
      this._loaded.delete(oldestName);
    }
    return [...this._loaded.keys()].join("|") !== before.join("|");
  }

  /** Visibility of a tool inside a legacy window — for tools/list (the loaded window is what the session sees). */
  isLoaded(name: string): boolean {
    return this._loaded.has(name);
  }

  /** Coerce near-miss values (as the Python toolkit's servers do) before handing arguments to a server. */
  private coerce(entry: Catalog["entries"][number], args: Record<string, unknown>): Record<string, unknown> {
    const kinds = new Map(entry.params.map(([n, t]) => [n, t] as const));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(args)) {
      try {
        if (kinds.get(k) === "integer" && (typeof v === "string" || typeof v === "number")) {
          const n = Number(v);
          if (Number.isFinite(n)) out[k] = Math.trunc(n);
          else out[k] = v;
        } else if (kinds.get(k) === "number" && typeof v === "string") {
          const n = Number(v);
          if (Number.isFinite(n)) out[k] = n;
          else out[k] = v;
        } else if (kinds.get(k) === "boolean" && typeof v === "string") {
          out[k] = ["true", "1", "yes"].includes(v.trim().toLowerCase());
        } else if (kinds.get(k) === "string" && v !== null && v !== undefined && typeof v !== "string") {
          out[k] = typeof v === "object" ? JSON.stringify(v) : String(v);
        } else {
          out[k] = v;
        }
      } catch {
        out[k] = v;
      }
    }
    return out;
  }
}
