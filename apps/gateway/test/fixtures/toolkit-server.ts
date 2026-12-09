/** The toolkit-style MCP server: serves `mcp-toolkit://catalog` and routes calls through `call_tool`.
 *
 * A small stand-in for the toolkit servers the desktop wires up (apps/media-mcp, apps/charts-mcp).
 * The marker file is written at spawn time so tests can assert (or fail) a lazy spawn.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { writeFileSync } from "node:fs";

const marker = process.env.FIXTURE_MARKER;
if (marker) {
  writeFileSync(marker, new Date().toISOString());
}

const CATALOG = [
  {
    name: "fixture__echo",
    description: "Echo the arguments back as JSON (toolkit-style inner server)",
    inputSchema: {
      type: "object",
      properties: { note: { type: "string", description: "A note to echo" } },
      required: [],
    },
  },
  {
    name: "fixture__ping",
    description: "Ping back a pong (toolkit-style inner server)",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
];

function callToolContent(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function buildServer() {
  const server = new McpServer(
    { name: "fixture-toolkit", version: "0.0.1" },
    { capabilities: { tools: {}, resources: {} } },
  );

  server.server.setRequestHandler("resources/list", async () => ({
    resources: [
      {
        uri: "mcp-toolkit://catalog",
        name: "Tool catalog",
        mimeType: "application/json",
      },
    ],
  }));

  server.server.setRequestHandler("resources/read", async (request) => {
    if (request.params.uri !== "mcp-toolkit://catalog") throw new Error(`Unknown resource: ${request.params.uri}`);
    return { contents: [{ uri: "mcp-toolkit://catalog", mimeType: "application/json", text: JSON.stringify(CATALOG) }] };
  });

  server.registerTool(
    "call_tool",
    {
      description: "Run the named tool; the toolkit wrapper (not a real tool)",
      inputSchema: z.object({
        name: z.string(),
        arguments: z.record(z.string(), z.unknown()).default({}),
      }),
    },
    async ({ name, arguments: args }) => {
      if (name === "fixture__echo") {
        return callToolContent(JSON.stringify({ echoed: args }));
      }
      if (name === "fixture__ping") {
        return callToolContent("pong");
      }
      return callToolContent(`unknown inner tool ${name}`);
    },
  );

  return server;
}

serveStdio(() => buildServer(), { legacy: "serve" });
