import { expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadServers } from "../src/config";

let dir: string;
let configPath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "vulcanus-config-"));
  configPath = join(dir, "servers.json");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function write(content: unknown): Promise<string> {
  await writeFile(configPath, JSON.stringify(content));
  return configPath;
}

test("parses a valid config and names servers from their keys", async () => {
  await write({
    mcpServers: {
      alpha: { command: "sh", args: ["-c", "echo"], env: { X: "1" } },
      beta: { url: "http://127.0.0.1:19001/mcp", headers: { "x-key": "v" } },
    },
  });
  const servers = await loadServers(configPath);
  expect(servers.map((s) => s.name)).toEqual(["alpha", "beta"]);
  expect(servers[0]).toMatchObject({ command: "sh", args: ["-c", "echo"], env: { X: "1" }, url: null, catalog: null });
  expect(servers[1]).toMatchObject({ url: "http://127.0.0.1:19001/mcp", headers: { "x-key": "v" }, command: null });
});

test("servers with disabled or enabled:false are skipped", async () => {
  await write({
    mcpServers: {
      on: { command: "sh" },
      off: { command: "sh", disabled: true },
      also_off: { command: "sh", enabled: false },
      remote: { url: "http://x", enabled: true, disabled: true },
    },
  });
  const servers = await loadServers(configPath);
  expect(servers.map((s) => s.name)).toEqual(["on"]);
});

test("rejects a server with both or neither transport", async () => {
  await write({ mcpServers: { bad: { command: "sh", url: "http://x" } } });
  await expect(loadServers(configPath)).rejects.toThrow(/bad/);

  await write({ mcpServers: { bad: { args: ["-x"] } } });
  await expect(loadServers(configPath)).rejects.toThrow(/bad/);
});

test("resolves relative catalog paths against the config directory", async () => {
  await write({ mcpServers: { alpha: { command: "sh", catalog: "catalog.json" } } });
  const [server] = await loadServers(configPath);
  expect(server!.catalog).toBe(join(dir, "catalog.json"));

  await write({ mcpServers: { alpha: { command: "sh", catalog: "/abs/catalog.json" } } });
  const [abs] = await loadServers(configPath);
  expect(abs!.catalog).toBe("/abs/catalog.json");
});

test("supports the mcp_servers alias and ignores unknown top-level keys", async () => {
  await write({ mcp_servers: { alpha: { command: "sh" } }, unrelated: true });
  const servers = await loadServers(configPath);
  expect(servers.map((s) => s.name)).toEqual(["alpha"]);
});

test("an empty or missing servers object is an error", async () => {
  await write({});
  await expect(loadServers(configPath)).rejects.toThrow(/no servers/);

  await write({ mcpServers: {} });
  await expect(loadServers(configPath)).rejects.toThrow(/no servers/);
});

test("a missing file is an error", async () => {
  await expect(loadServers(join(dir, "nonexistent.json"))).rejects.toThrow();
});

test("a malformed JSON file is an error", async () => {
  await writeFile(configPath, "{ not json");
  await expect(loadServers(configPath)).rejects.toThrow();
});

test("a spec that fails validation names the server", async () => {
  await write({ mcpServers: { broken: { command: 42 } } });
  await expect(loadServers(configPath)).rejects.toThrow(/broken/);
});
