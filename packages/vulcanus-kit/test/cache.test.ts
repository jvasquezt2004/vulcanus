import { expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultCacheDir, readCatalogCache, serverId, writeCatalogCache } from "../src/cache";
import type { ServerConfig } from "../src/config";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "vulcanus-cache-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const config = (over: Partial<ServerConfig> = {}): ServerConfig => ({
  name: "fixture",
  command: "/bin/tool",
  args: ["--flag"],
  env: { A: "1" },
  url: null,
  headers: {},
  disabled: false,
  enabled: true,
  catalog: null,
  ...over,
});

test("round trip: write then read, with a tool and usesCatalog flag", async () => {
  await writeCatalogCache(dir, config(), {
    usesCatalog: true,
    tools: [{ name: "a__b", inputSchema: { type: "object" }, description: "d" }],
  });
  const read = await readCatalogCache(dir, config());
  expect(read?.usesCatalog).toBe(true);
  expect(read?.tools.map((t) => t.name)).toEqual(["a__b"]);
});

test("an older cache entry is treated as absent", async () => {
  const path = join(dir, "catalogs", `${serverId(config())}.json`);
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(dir, "catalogs"), { recursive: true });
  await writeFile(path, JSON.stringify({
    usesCatalog: false,
    tools: [{ name: "a__b", inputSchema: { type: "object" } }],
  }));
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await utimes(path, old, old);
  expect(await readCatalogCache(dir, config())).toBeNull();
});

test("a different command means a different entry", async () => {
  await writeCatalogCache(dir, config(), { usesCatalog: false, tools: [{ name: "a__b", inputSchema: { type: "object" } }] });
  expect(await readCatalogCache(dir, config({ command: "/bin/other" }))).toBeNull();
});

test("serverId is stable and distinct across configs", async () => {
  expect(serverId(config())).toBe(serverId(config()));
  expect(serverId(config())).not.toBe(serverId(config({ url: "http://x", command: null, args: [] })));
});

test("defaultCacheDir is a non-empty path", () => {
  expect(defaultCacheDir().length).toBeGreaterThan(0);
});
