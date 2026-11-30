/** Ordinary MCP server (no toolkit catalog resource, no call_tool wrapper).
 *
 * A minimal two-tool server used to verify the gateway's ordinary-server path.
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

function buildServer() {
  const server = new McpServer(
    { name: "fixture-ordinary", version: "0.0.1" },
    { capabilities: { tools: {} } },
  );
  server.registerTool(
    "greet",
    {
      description: "Greet someone by name",
      inputSchema: z.object({ name: z.string().describe("The name to greet") }),
    },
    async ({ name }) => ({ content: [{ type: "text" as const, text: `hello ${name}` }] }),
  );
  server.registerTool(
    "echo_args",
    {
      description: "Echo the arguments back as JSON",
      inputSchema: z.object({ note: z.string().optional() }),
    },
    async (args) => ({ content: [{ type: "text" as const, text: JSON.stringify(args) }] }),
  );
  return server;
}

serveStdio(() => buildServer(), { legacy: "serve" });
