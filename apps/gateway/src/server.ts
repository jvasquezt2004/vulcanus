/** The stdio server: serves the gateway to agents on 2025-era and 2026-07-28 connections.
 *
 * One McpServer instance per connection (serveStdio calls the factory per connection); the gateway
 * object itself is shared and spawns downstream servers lazily. A legacy session gets the LRU-visible
 * window of loaded tools in tools/list; a modern session gets the two global tools plus the catalog
 * resource (and `call_tool` for everything).
 */
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import type { Gateway } from "./gateway.ts";

export interface ServerHandleOptions {
  name: string;
  version?: string;
}

function isModern(mcp: McpServer): boolean {
  const version = (mcp.server as unknown as { getNegotiatedProtocolVersion(): string | undefined }).getNegotiatedProtocolVersion();
  return (version ?? "2025-11-25") >= "2026-07-28";
}

function stripUndefined(out: Record<string, unknown>, tool: { name: string; description?: string; inputSchema?: Record<string, unknown>; outputSchema?: Record<string, unknown> }) {
  out.name = tool.name;
  out.inputSchema = tool.inputSchema;
  if (tool.description) out.description = tool.description;
  if (tool.outputSchema) out.outputSchema = tool.outputSchema;
  return out;
}

function exposeTool(tool: { name: string; description?: string; inputSchema?: Record<string, unknown>; outputSchema?: Record<string, unknown> }) {
  return stripUndefined({ name: "", inputSchema: {} } as Record<string, unknown>, tool);
}

export function startServer(gateway: Gateway, options: ServerHandleOptions) {
  const legacySessions = new Set<McpServer>();

  // One call per legacy connection that changed its window (search or downstream refresh).
  gateway.settings.notify = () => {
    for (const mcp of [...legacySessions]) {
      if (mcp.isConnected()) {
        mcp.server.sendToolListChanged().catch(() => {});
      } else {
        legacySessions.delete(mcp);
      }
    }
  };

  // The transport is created once, at boot, and passed to serveStdio: teardown fires on the wire
  // close (the only channel where the connection genuinely ends), never on probe-instance discards.
  const transport = new StdioServerTransport();
  transport.onclose = () => {
    void gateway.closeAll();
  };

  const handle = serveStdio(
    () => {
      const mcp = new McpServer(
        { name: options.name, version: options.version ?? "0.1.0" },
        {
          capabilities: {
            tools: { listChanged: true },
            resources: { subscribe: true, listChanged: true },
          },
          instructions: gateway.instructions,
        },
      );

      // Legacy connections receive list_changed as an unsolicited notification; track them on first contact.
      const maybeRegister = () => {
        if (!isModern(mcp) && !legacySessions.has(mcp)) legacySessions.add(mcp);
      };

      mcp.server.setRequestHandler("tools/list", async () => {
        maybeRegister();
        gateway.warmEngine();
        return { tools: gateway.visible(isModern(mcp)).map(exposeTool) } as never;
      });

      mcp.server.setRequestHandler("tools/call", async (request) => {
        maybeRegister();
        const name = request.params.name;
        const args = (request.params.arguments ?? {}) as Record<string, unknown>;
        return gateway.handleCall(name, args, isModern(mcp)) as never;
      });

      mcp.server.setRequestHandler("resources/list", async () => {
        return {
          resources: [
            {
              uri: "mcp-toolkit://catalog",
              name: "Tool catalog",
              mimeType: "application/json",
            },
          ],
        };
      });

      mcp.server.setRequestHandler("resources/read", async (request) => {
        if (request.params.uri !== "mcp-toolkit://catalog") {
          throw new Error(`Unknown resource: ${request.params.uri}`);
        }
        const catalog = gateway.catalogEntry.entries.map((e) => exposeTool(e.exposed()));
        return {
          contents: [
            {
              uri: "mcp-toolkit://catalog",
              mimeType: "application/json",
              text: JSON.stringify(catalog),
            },
          ],
        };
      });

      return mcp;
    },
    { legacy: "serve", transport },
  );

  return {
    handle,
    close: async () => {
      await handle.close();
      await gateway.closeAll();
    },
  };
}
