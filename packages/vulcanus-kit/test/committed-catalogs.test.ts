/** The committed static catalogs must stay loadable by the Bun gateway — cheap guard against a regenerated or
 *  partially-written file shipping broken. */
import { describe, expect, test } from "bun:test";
import { loadStaticCatalog } from "../src/static-catalog";
import * as path from "node:path";

// The repo root is two levels above this file: packages/vulcanus-kit/test.
const repoRoot = path.resolve(import.meta.dir, "..", "..", "..");

const catalogs: Array<{ app: string; file: string }> = [
  { app: "apps/mcp", file: "catalog.json" },
  { app: "apps/media-mcp", file: "catalog.json" },
];

describe("committed static catalogs", () => {
  for (const { app, file } of catalogs) {
    test(`${app}/${file} loads as a toolkit envelope`, async () => {
      const catalog = await loadStaticCatalog(path.join(repoRoot, app, file));
      expect(catalog.usesCatalog).toBe(true);
      expect(catalog.tools.length).toBeGreaterThan(0);
      for (const tool of catalog.tools) {
        expect(tool.name).toMatch(/^[A-Za-z0-9_-]+__[A-Za-z0-9_-]+$/);
        expect(tool.inputSchema).toBeDefined();
      }
      const names = catalog.tools.map((t) => t.name);
      expect(new Set(names).size).toBe(names.length);
    });
  }
});
