/** The stdio server behind a direct MCP capability: register named tools, serve stdio.
 *
 * The lifecycle every direct MCP app (memory today, charts later) needs, extracted from the gateway
 * and the Python memory-mcp so nothing is wired twice:
 *  - tools are registered once and served to every connection;
 *  - `instructions` is a static string computed once at boot (startup memories are baked in);
 *  - prompts are served statically;
 *  - `callTool` serves the no-init invocation: a tool call without the MCP handshake, for tests
 *    and for bounded passes that must not open a transport;
 *  - the transport close calls `close` (sqlite store teardown).
 */
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { textResult, type ToolResult } from "./text.ts";
import { NO_CONTEXT, type DirectTool, type ToolContext } from "./direct-tool.ts";

export interface PromptDef {
  name: string;
  description: string;
  get(): { description?: string; messages: { role: "user"; content: { type: "text"; text: string } }[] };
}

export interface DirectServerOptions {
  name: string;
  version?: string;
  /** Static instructions for every connection (startup memory is baked in at boot). */
  instructions?: string;
  prompts?: PromptDef[];
  /** Called when the transport closes — closes the sqlite store, releases the embedder. */
  close?: () => Promise<void> | void;
}

export class DirectServer {
  private tools = new Map<string, DirectTool>();
  private prompts = new Map<string, PromptDef>();

  constructor(private options: DirectServerOptions) {
    for (const prompt of options.prompts ?? []) {
      if (this.prompts.has(prompt.name)) throw new Error(`duplicate prompt ${JSON.stringify(prompt.name)}`);
      this.prompts.set(prompt.name, prompt);
    }
  }

  register(tool: DirectTool): this {
    if (this.tools.has(tool.name)) throw new Error(`duplicate tool ${JSON.stringify(tool.name)}`);
    this.tools.set(tool.name, tool);
    return this;
  }

  listTools(): { name: string; description: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown> }[] {
    return [...this.tools.values()].map((tool) => ({
      name: tool.definition.name,
      description: tool.definition.description,
      inputSchema: tool.definition.inputSchema,
      ...(tool.definition.outputSchema ? { outputSchema: tool.definition.outputSchema } : {}),
    }));
  }

  /** No-init invocation: run a tool without the MCP handshake. */
  async callTool(name: string, args: Record<string, unknown> = {}, ctx: ToolContext = NO_CONTEXT): Promise<ToolResult> {
    const tool = this.tools.get(name);
    if (!tool) return textResult(`Unknown tool: ${name}`, true);
    return await tool.execute(args, ctx);
  }

  listPrompts(): { name: string; description: string }[] {
    return [...this.prompts.values()].map((p) => ({ name: p.name, description: p.description }));
  }

  getPrompt(name: string) {
    const prompt = this.prompts.get(name);
    if (!prompt) throw new Error(`unknown prompt ${JSON.stringify(name)}`);
    return prompt.get();
  }

  start() {
    const transport = new StdioServerTransport();
    transport.onclose = () => {
      void this.options.close?.();
    };
    return serveStdio(
      () => {
        const mcp = new McpServer(
          { name: this.options.name, version: this.options.version ?? "0.2.0" },
          {
            capabilities: { tools: {}, prompts: {} },
            ...(this.options.instructions !== undefined ? { instructions: this.options.instructions } : {}),
          },
        );
        mcp.server.setRequestHandler("tools/list", async () => ({ tools: this.listTools() }) as never);
        mcp.server.setRequestHandler("tools/call", async (request, extra) => {
          return (await this.callTool(
            request.params.name,
            (request.params.arguments ?? {}) as Record<string, unknown>,
            requestContext(extra),
          )) as never;
        });
        if (this.prompts.size > 0) {
          mcp.server.setRequestHandler("prompts/list", async () => ({ prompts: this.listPrompts() }) as never);
          mcp.server.setRequestHandler("prompts/get", async (request) => {
            const prompt = this.getPrompt(request.params.name);
            return { description: prompt.description, messages: prompt.messages } as never;
          });
        }
        return mcp;
      },
      { legacy: "serve", transport },
    );
  }
}

/** The per-call context from the SDK's request extra: progress when the caller sent a progress token. */
function requestContext(extra: unknown): ToolContext {
  const req = (extra as { mcpReq?: { _meta?: { progressToken?: string | number }; notify?: (n: unknown) => Promise<void>; signal?: AbortSignal } })?.mcpReq;
  if (!req) return NO_CONTEXT;
  const token = req._meta?.progressToken;
  return {
    signal: req.signal ?? NO_CONTEXT.signal,
    progress(done, total, message) {
      if (token === undefined || !req.notify) return;
      // Progress is a courtesy: a client that went away must not fail the tool.
      req.notify({
        method: "notifications/progress",
        params: { progressToken: token, progress: done, ...(total !== undefined ? { total } : {}), ...(message ? { message } : {}) },
      }).catch(() => {});
    },
  };
}

export type { DirectTool, ToolContext } from "./direct-tool.ts";
