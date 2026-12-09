import { expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadStaticCatalog } from "../src/static-catalog";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "vulcanus-static-catalog-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function write(name: string, content: unknown): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

test("bare array: tools, direct-call style", async () => {
  const path = await write("bare.json", [
    { name: "vulcanus__transcribe_audio", description: "d", inputSchema: { type: "object" } },
    { name: "vulcanus__get_word_timestamps", inputSchema: { type: "object" } },
  ]);
  const catalog = await loadStaticCatalog(path);
  expect(catalog.usesCatalog).toBe(false);
  expect(catalog.tools.map((t) => t.name)).toEqual(["vulcanus__transcribe_audio", "vulcanus__get_word_timestamps"]);
});

test("envelope: toolkit style with a catalog resource", async () => {
  const path = await write("envelope.json", {
    version: 1,
    usesCatalog: true,
    tools: [{ name: "vulcanus__transcribe_audio", description: "d", inputSchema: { type: "object" }, outputSchema: { type: "object" } }],
  });
  const catalog = await loadStaticCatalog(path);
  expect(catalog.usesCatalog).toBe(true);
  expect(catalog.tools[0]!.outputSchema).toEqual({ type: "object" });
});

test("rejects duplicates, missing fields and invalid JSON", async () => {
  const dups = await write("dups.json", [
    { name: "a__b", inputSchema: { type: "object" } },
    { name: "a__b", inputSchema: { type: "object" } },
  ]);
  await expect(loadStaticCatalog(dups)).rejects.toThrow(/duplicate/);

  const bad = await write("bad.json", [{ name: "" }]);
  await expect(loadStaticCatalog(bad)).rejects.toThrow();

  const notjson = await write("broken.json", "{ not json");
  await expect(loadStaticCatalog(notjson)).rejects.toThrow(/invalid JSON/);
});

test("an envelope missing a name is rejected", async () => {
  const path = await write("envelope.json", { version: 1, tools: [{ description: "d" }] });
  await expect(loadStaticCatalog(path)).rejects.toThrow();

  const noInputSchema = await write("no-input-schema.json", [{ name: "a__b" }]);
  await expect(loadStaticCatalog(noInputSchema)).rejects.toThrow();
});
