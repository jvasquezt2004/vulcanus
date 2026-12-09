/** The committed static catalogs must stay loadable by the Bun gateway — cheap guard against a regenerated or
 *  partially-written file shipping broken. */
import { describe, expect, test } from "bun:test";
import { loadStaticCatalog } from "../src/static-catalog";
import * as path from "node:path";

// The repo root is two levels above this file: packages/vulcanus-kit/test.
const repoRoot = path.resolve(import.meta.dir, "..", "..", "..");

// usesCatalog: a toolkit server (calls go through its call_tool) or a server whose tools are called directly.
const catalogs: Array<{ app: string; file: string; usesCatalog: boolean }> = [
  { app: "apps/models", file: "catalog.json", usesCatalog: false },
  { app: "apps/media-mcp", file: "catalog.json", usesCatalog: true },
];

describe("committed static catalogs", () => {
  for (const { app, file, usesCatalog } of catalogs) {
    test(`${app}/${file} loads, ${usesCatalog ? "as a toolkit envelope" : "with direct tools"}`, async () => {
      const catalog = await loadStaticCatalog(path.join(repoRoot, app, file));
      expect(catalog.usesCatalog).toBe(usesCatalog);
      expect(catalog.tools.length).toBeGreaterThan(0);
      for (const tool of catalog.tools) {
        // Toolkit catalogs are namespaced by the server; direct tools carry their own plain names.
        expect(tool.name).toMatch(usesCatalog ? /^[A-Za-z0-9_-]+__[A-Za-z0-9_-]+$/ : /^[A-Za-z0-9_-]+$/);
        expect(tool.inputSchema).toBeDefined();
      }
      const names = catalog.tools.map((t) => t.name);
      expect(new Set(names).size).toBe(names.length);
    });
  }
});
