/** Tool catalog: namespacing, dedup and search summaries for the tools behind one gateway.
 *
 * Ported from packages/mcp-toolkit/src/mcp_toolkit/catalog.py. Tools are plain objects (no MCP
 * SDK dependency) so this works for any server definition the gateway holds.
 */

export interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

export interface SourceLike {
  readonly name: string;
  readonly instructions: string | null;
  readonly tools: ToolDefinition[];
}

export function slug(text: string): string {
  return text.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "x";
}

export function jsonType(prop: unknown): string {
  // The type of a parameter; an optional one (anyOf with null) has the type of its other branch.
  if (typeof prop !== "object" || prop === null || Array.isArray(prop)) return "";
  const obj = prop as Record<string, unknown>;
  if ("type" in obj) return String(obj["type"]);
  const anyOf = Array.isArray(obj["anyOf"]) ? obj["anyOf"] : [];
  const types = new Set<string>();
  for (const branch of anyOf) {
    if (typeof branch === "object" && branch !== null) {
      const t = (branch as Record<string, unknown>)["type"];
      if (t !== undefined && t !== null && t !== "null") types.add(String(t));
    }
  }
  return [...types].sort().join("|");
}

export type Param = readonly [name: string, type: string, description: string, required: boolean];

export class Entry {
  public readonly name: string; // what the agent sees: <server>__<tool>
  public readonly server: string;
  public readonly tool: ToolDefinition;

  constructor(name: string, server: string, tool: ToolDefinition) {
    this.name = name;
    this.server = server;
    this.tool = tool;
  }

  get description(): string {
    return (this.tool.description ?? "").trim();
  }

  get schema(): Record<string, unknown> {
    return this.tool.inputSchema ?? { type: "object", properties: {} };
  }

  get params(): Param[] {
    const props = (this.schema["properties"] as Record<string, unknown> | undefined) ?? {};
    const required = new Set((this.schema["required"] as string[] | undefined) ?? []);
    return Object.entries(props).map(([n, p]) => {
      const description = (typeof p === "object" && p !== null && !Array.isArray(p)
        ? ((p as Record<string, unknown>)["description"] as string | undefined)
        : undefined) ?? "";
      return [n, jsonType(p), String(description), required.has(n)] as const;
    });
  }

  /** What the search looks at: name, description, every parameter's name and description. */
  get text(): string {
    const params = this.params.map(([n, , d]) => `${n} ${d}`).join(" ");
    return `${this.tool.name} ${this.server} ${this.description} ${params}`.trim();
  }

  /** What the search understands: the tool's own name as words, and its description. */
  get summary(): string {
    const last = this.tool.name.includes("__") ? this.tool.name.slice(this.tool.name.lastIndexOf("__") + 2) : this.tool.name;
    return `${last.replace(/_/g, " ")}: ${this.description}`;
  }

  get short(): string {
    const first = this.description.split(". ")[0].replace(/\.+$/, "").replace(/\n/g, " ");
    return first.length <= 70 ? first : first.slice(0, 67).trimEnd() + "...";
  }

  /** The tool as the agent receives it once loaded: the original definition under the gateway's name. */
  exposed(): ToolDefinition {
    return { ...this.tool, name: this.name };
  }
}

export class Catalog {
  public entries: Entry[] = [];
  public byName = new Map<string, number>();

  constructor(downstreams: SourceLike[]) {
    for (const d of downstreams) {
      for (const t of d.tools) {
        const base = `${slug(d.name)}__${slug(t.name)}`;
        let name = base.slice(0, 64);
        let suffix = 1;
        while (this.byName.has(name)) {
          const ending = `_${suffix}`;
          name = base.slice(0, 64 - ending.length) + ending;
          suffix += 1;
        }
        this.byName.set(name, this.entries.length);
        this.entries.push(new Entry(name, d.name, t));
      }
    }
  }

  get length(): number {
    return this.entries.length;
  }

  /** A minimal map of what exists, for the description of search_tools. */
  indexText(downstreams: SourceLike[], fullBelow = 40): string {
    if (this.entries.length <= fullBelow) {
      return "Tools available:\n" + this.entries.map((e) => `- ${e.name}: ${e.short}`).join("\n");
    }
    const counts = new Map<string, number>();
    for (const e of this.entries) counts.set(e.server, (counts.get(e.server) ?? 0) + 1);
    const notes = new Map<string, string>();
    for (const d of downstreams) {
      notes.set(d.name, (d.instructions ?? "").trim().split("\n")[0].slice(0, 100));
    }
    const lines = [...counts.entries()].map(([s, n]) => {
      const note = notes.get(s);
      return `- ${s} (${n} tools)${note ? ": " + note : ""}`;
    });
    return "Servers behind this one:\n" + lines.join("\n");
  }
}
