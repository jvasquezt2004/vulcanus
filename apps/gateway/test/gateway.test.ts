/** Integration tests for the Bun MCP gateway, exercised through the real wire.
 *
 * Each case spawns the actual gateway (`src/main.ts --config <fixture>`) and talks to it over the
 * protocol like an agent would: modern and legacy, static catalog and live discovery.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const gatewayEntry = join(repoRoot, "apps/gateway/src/main.ts");
const ordinaryFixture = join(repoRoot, "apps/gateway/test/fixtures/ordinary-server.ts");
const toolkitFixture = join(repoRoot, "apps/gateway/test/fixtures/toolkit-server.ts");
const pythonGatewayEntry = join(repoRoot, "packages/mcp-toolkit");

let dir: string;
let gatewayClients: Client[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "vulcanus-gateway-test-"));
  gatewayClients = [];
});

afterEach(async () => {
  await Promise.allSettled(gatewayClients.map((c) => c.close()));
  gatewayClients = [];
  await rm(dir, { recursive: true, force: true });
});

async function writeConfig(name: string, spec: Record<string, unknown>): Promise<string> {
  const configPath = join(dir, name);
  await writeFile(configPath, JSON.stringify({ mcpServers: { fixture: spec } }));
  return configPath;
}

async function connectGateway(
  configPath: string,
  mode: "auto" | "legacy" = "auto",
  extraArgs: string[] = [],
): Promise<Client> {
  const client = new Client({ name: "gw-test", version: "0.0.1" }, { versionNegotiation: { mode } });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [gatewayEntry, "--config", configPath, "--no-embeddings", "--cache-dir", join(dir, ".cache"), ...extraArgs],
    env: { ...process.env, FIXTURE_MARKER: join(dir, "marker.txt") },
  });
  await client.connect(transport);
  gatewayClients.push(client);
  return client;
}

const hasFile = async (path: string) => existsSync(path);

async function firstText(result: unknown): Promise<string> {
  const content = (result as { content?: { type: string; text?: string }[] })?.content ?? [];
  const texts = content.filter((b) => b.type === "text").map((b) => b.text ?? "");
  return texts.join("\n");
}

describe("the ordinary server: live discovery", () => {
  test("connects, advertises globals, and routes calls to the inner tools", async () => {
    const config = await writeConfig("cfg1.json", {
      command: process.execPath,
      args: ["run", ordinaryFixture],
    });
    const client = await connectGateway(config);

    const modern = client.getProtocolEra() === "modern";
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);
    expect(names).toContain("search_tools");
    expect(names).toContain("call_tool");
    // Modern connections see only the global tools. Legacy connections see the same plus the window.
    if (modern) expect(names).not.toContain("fixture__greet");

    // search_tools returns something relevant and contains the tool description.
    const search = await client.callTool({
      name: "search_tools",
      arguments: { query: "greet someone" },
    });
    const how = await firstText(search);
    expect(how).toContain("greet");

    // The first hit names the tool; call it through call_tool.
    const firstLine = how.split("\n").find((l) => l.startsWith("- "));
    const toolName = firstLine!.split(":")[0]!.slice(2).trim();
    const result = await client.callTool({
      name: "call_tool",
      arguments: { name: toolName, arguments: { name: "alice" } },
    });
    const text = await firstText(result);
    expect(text).toContain("hello alice");
  });

  test("reports an honest error for unknown tools", async () => {
    const config = await writeConfig("cfg2.json", {
      command: process.execPath,
      args: ["run", ordinaryFixture],
    });
    const client = await connectGateway(config);

    const result = await client.callTool({ name: "call_tool", arguments: { name: "fixture__nope", arguments: {} } });
    const text = await firstText(result);
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(text).toContain("Unknown tool");
  });
});

describe("the toolkit-style server: double namespacing + catalog wrapper", () => {
  test("indexes through the catalog resource and calls through call_tool", async () => {
    const config = await writeConfig("cfg3.json", {
      command: process.execPath,
      args: ["run", toolkitFixture],
    });
    const client = await connectGateway(config);

    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(expect.arrayContaining(["search_tools", "call_tool"]));

    const search = await client.callTool({ name: "search_tools", arguments: { query: "echo the note" } });
    const firstLine = (await firstText(search)).split("\n").find((l) => l.startsWith("- "));
    const toolName = firstLine!.split(":")[0]!.slice(2).trim();
    // The inner server exposes fixture__echo (already namespaced); the gateway re-namespaces it.
    expect(toolName).toBe("fixture__fixture__echo");

    const result = await client.callTool({
      name: "call_tool",
      arguments: { name: toolName, arguments: { note: "hi" } },
    });
    const text = await firstText(result);
    expect(text).toContain("hi");
  });
});

describe("the model server behind its committed catalog", () => {
  test("calls reach its tools directly (no call_tool wrapper)", async () => {
    const models = join(repoRoot, "apps/models");
    const config = await writeConfig("models.json", {
      command: process.execPath,
      args: ["run", join(models, "src/index.ts")],
      catalog: join(models, "catalog.json"),
    });
    const client = await connectGateway(config);
    // A missing required argument is answered by the server's own validation: no model is loaded.
    const result = await client.callTool({ name: "call_tool", arguments: { name: "fixture__suggest_emoji", arguments: {} } });
    const text = await firstText(result);
    expect(text).not.toContain("Unknown tool");
    expect(text).toContain("text");
  }, 30_000);
});

describe("the static catalog route", () => {
  test("never spawns the downstream on boot, then spawns lazily on first call", async () => {
    const catalogPath = join(dir, "catalog.json");
    await writeFile(
      catalogPath,
      JSON.stringify({
        version: 1,
        usesCatalog: false,
        tools: [
          {
            name: "echo_args",
            description: "Echo the arguments back as JSON",
            inputSchema: {
              type: "object",
              properties: { note: { type: "string" } },
              required: [],
            },
          },
        ],
      }),
    );
    const marker = join(dir, "marker.txt");
    const config = await writeConfig("cfg4.json", {
      command: process.execPath,
      args: ["run", ordinaryFixture],
      catalog: catalogPath,
      env: { FIXTURE_MARKER: marker },
    });

    const client = await connectGateway(config);
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);
    expect(names).toContain("search_tools");
    expect(names).toContain("call_tool");

    // No downstream process spawns after listing tools — the static snapshot is the catalog.
    expect(await hasFile(marker)).toBe(false);

    // First call spawns the server.
    const result = await client.callTool({
      name: "call_tool",
      arguments: { name: "fixture__echo_args", arguments: { note: "late" } },
    });
    expect(await hasFile(marker)).toBe(true);
    expect(await firstText(result)).toContain("late");
  });
});

describe("legacy connections: the visible window", () => {
  test("loads tools into the legacy window — and tools/list grows with it", async () => {
    const config = await writeConfig("cfg5.json", {
      command: process.execPath,
      args: ["run", ordinaryFixture],
    });
    const client = await connectGateway(config, "legacy");

    const before = await client.listTools();
    const namesBefore = before.tools.map((t) => t.name);
    expect(namesBefore).toContain("search_tools");
    expect(namesBefore).toContain("call_tool");

    await client.callTool({ name: "search_tools", arguments: { query: "greet someone" } });
    const after = await client.listTools();
    const namesAfter = after.tools.map((t) => t.name);
    // The search loads the matching tool into the legacy window: it now appears directly.
    expect(namesAfter.length).toBeGreaterThan(namesBefore.length);
    expect(namesAfter.some((n) => n.endsWith("greet"))).toBe(true);
  });

  test("reports unavailable-direct for a tool not yet loaded", async () => {
    const config = await writeConfig("cfg6.json", {
      command: process.execPath,
      args: ["run", ordinaryFixture],
    });
    const client = await connectGateway(config, "legacy");

    const result = await client.callTool({
      name: "fixture__greet",
      arguments: { name: "alice" },
    });
    const text = await firstText(result);
    expect(text).toContain("not in your tool list");
  });
});

describe("proxy mode", () => {
  test("exposes only the global tools, in legacy and modern connections", async () => {
    const config = await writeConfig("cfg7.json", {
      command: process.execPath,
      args: ["run", ordinaryFixture],
    });
    const client = await connectGateway(config, "legacy", ["--mode", "proxy"]);

    const before = await client.listTools();
    const names = before.tools.map((t) => t.name);
    expect(names).toContain("search_tools");
    expect(names).toContain("call_tool");
    expect(names.length).toBe(2);

    // Even after a search the window stays empty: a search in proxy mode does not load tools.
    await client.callTool({ name: "search_tools", arguments: { query: "greet" } });
    const after = await client.listTools();
    expect(after.tools.length).toBe(2);
  });
});

describe("nested gateway: TS in front of the Python mcp-gateway", () => {
  test("finds and routes through the inner Python gateway", async () => {
    const innerConfig = join(dir, "inner-config.json");
    await writeFile(
      innerConfig,
      JSON.stringify({
        mcpServers: {
          "fixture-inner": { command: process.execPath, args: ["run", ordinaryFixture] },
        },
      }),
    );
    const outerConfig = join(dir, "outer-config.json");
    await writeFile(
      outerConfig,
      JSON.stringify({
        mcpServers: {
          "py-gateway": {
            command: "uv",
            args: ["run", "--project", pythonGatewayEntry, "mcp-gateway", "--config", innerConfig, "--mode", "proxy", "--no-embeddings"],
          },
        },
      }),
    );

    const client = await connectGateway(outerConfig);
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(expect.arrayContaining(["search_tools", "call_tool"]));

    const search = await client.callTool({ name: "search_tools", arguments: { query: "greet someone" } });
    const firstLine = (await firstText(search)).split("\n").find((l) => l.startsWith("- "));
    const toolName = firstLine!.split(":")[0]!.slice(2).trim();
    // Outer namespace + inner-server namespace + inner tool — the double namespacing, byte-for-byte.
    expect(toolName).toBe("py-gateway__fixture-inner__greet");

    const result = await client.callTool({
      name: "call_tool",
      arguments: { name: toolName, arguments: { name: "alice" } },
    });
    expect(await firstText(result)).toContain("hello alice");
  }, 120_000);
});

describe("downstream change notifications", () => {
  test("a downstream announcing a new tool makes it searchable", async () => {
    const config = await writeConfig("cfg8.json", {
      command: process.execPath,
      args: ["run", ordinaryFixture],
    });
    const client = await connectGateway(config);

    const before = await client.callTool({ name: "search_tools", arguments: { query: "late tool" } });
    expect(await firstText(before)).not.toContain("late_tool");

    const announced = await client.callTool({
      name: "call_tool",
      arguments: { name: "fixture__announce_change", arguments: {} },
    });
    expect(await firstText(announced)).toContain("announced");

    // The outer gateway re-reads the catalog after the change broadcast; poll until it does.
    let found = false;
    for (let i = 0; i < 40; i++) {
      const search = await client.callTool({ name: "search_tools", arguments: { query: "late tool" } });
      if ((await firstText(search)).includes("late_tool")) {
        found = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(found).toBe(true);
  }, 60_000);
});

describe("disk catalog cache", () => {
  test("a warm cache serves the boot without spawning the server", async () => {
    const marker = join(dir, "marker.txt");
    const spec = {
      command: process.execPath,
      args: ["run", ordinaryFixture],
      env: { FIXTURE_MARKER: marker },
    };
    const config = await writeConfig("cfg9.json", spec);

    // First boot: live connect, marker spawns, catalog writes the cache.
    const firstClient = await connectGateway(config);
    const tools = await firstClient.listTools();
    expect(tools.tools.map((t) => t.name)).toContain("search_tools");
    await firstClient.close();
    gatewayClients = gatewayClients.filter((c) => c !== firstClient);

    expect(await hasFile(marker)).toBe(true);

    // Second boot with the warm cache: nothing spawns.
    await rm(marker, { force: true });
    const secondClient = await connectGateway(config);
    const tools2 = await secondClient.listTools();
    expect(tools2.tools.map((t) => t.name)).toContain("search_tools");
    expect(await hasFile(marker)).toBe(false);
  }, 60_000);
});

describe("the toolkit static catalog route", () => {
  test("an envelope snapshot boots without spawning and routes through the call_tool wrapper", async () => {
    const catalogPath = join(dir, "catalog.json");
    await writeFile(
      catalogPath,
      JSON.stringify({
        version: 1,
        usesCatalog: true,
        tools: [
          {
            name: "fixture__ping",
            description: "Ping back a pong (toolkit-style inner server)",
            inputSchema: { type: "object", properties: {}, required: [] },
          },
        ],
      }),
    );
    const marker = join(dir, "marker.txt");
    const config = await writeConfig("cfg8.json", {
      command: process.execPath,
      args: ["run", toolkitFixture],
      catalog: catalogPath,
      env: { FIXTURE_MARKER: marker },
    });

    const client = await connectGateway(config);
    await client.listTools();
    expect(await hasFile(marker)).toBe(false);

    const result = await client.callTool({
      name: "call_tool",
      arguments: { name: "fixture__fixture__ping", arguments: {} },
    });
    expect(await hasFile(marker)).toBe(true);
    expect(await firstText(result)).toBe("pong");
  });
});
