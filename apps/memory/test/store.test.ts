import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, iso, parseTime, looksLikeSecret, refuseSecrets, MemoryStoreError } from "../src/store";

let dir: string;
let store: MemoryStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vulcanus-store-"));
  store = new MemoryStore(join(dir, "memory.db"), null, () => 1_770_000_000.0);
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

test("remember stores, hides nothing, and merges entities on duplicate save", async () => {
  const created = await store.remember("Ana lives in Berlin", { entities: ["Ana"] });
  expect(created.created).toBe(true);
  const dup = await store.remember("Ana lives in Berlin", { entities: ["Berlin"] });
  expect(dup.created).toBe(false);
  expect(dup.memory.id).toBe(created.memory.id);
  expect(dup.memory.entities.sort()).toEqual(["Ana", "Berlin"]);
});

test("remember refuses secrets, invalid kinds and importance out of range", async () => {
  await expect(store.remember("My password: hunter2" as string)).rejects.toThrow(MemoryStoreError as any);
  await expect(store.remember("plain text", { kind: "bogus" })).rejects.toThrow(/kind must be one of/);
  await expect(store.remember("plain text", { importance: 1.5 })).rejects.toThrow(/importance must be between/);
});

test("recall with no query returns active pinned first, then importance", async () => {
  await store.remember("low", { importance: 0.2 });
  await store.remember("high", { importance: 0.9, pinned: true });
  await store.remember("mid", { importance: 0.5 });
  const hits = await store.recall(null);
  expect(hits.map((h) => h.memory.text)).toEqual(["high", "mid", "low"]);
});

test("recall matches by keywords and reports related memories via entities", async () => {
  await store.remember("Ana lives in Berlin", { entities: ["Ana"] });
  await store.remember("Otto likes sourdough", { entities: ["Otto"] });
  await store.remember("Ana works at Vulcanus", { entities: ["Ana"] });
  const hits = await store.recall("Berlin", { hops: 1 });
  // the direct hit is the memory matching Berlin; the related one shares entity Ana via the seed
  const direct = hits.find((h) => h.memory.text === "Ana lives in Berlin");
  expect(direct).toBeDefined();
  expect(direct!.via).toBeNull();
  const related = hits.find((h) => h.memory.text === "Ana works at Vulcanus");
  expect(related?.via).toBe("Ana");
  expect(hits.map((h) => h.memory.text)).not.toContain("Otto likes sourdough");
});

test("update supersedes; history stays queryable", async () => {
  const { memory } = await store.remember("Ana lives in Munich", {});
  const updated = await store.update(memory.id, { action: "supersede", text: "Ana lives in Hamburg" });
  expect(updated.previous?.status).toBe("superseded");
  expect(updated.memory.id).not.toBe(memory.id);
  const active = await store.recall("Hamburg", { hops: 0 });
  expect(active.map((h) => h.memory.text)).toEqual(["Ana lives in Hamburg"]);
  const asOfBefore = await store.recall("Munich", { as_of: "2021-01-01", hops: 0, include_history: false });
  expect(asOfBefore).toHaveLength(0); // as of 2021: nothing is true yet
});

test("forget invalidate keeps history; sweep archives faded memories only", async () => {
  const { memory } = await store.remember("stale one", { importance: 0.02 });
  const preview = await store.forget({ ids: [memory.id] });
  expect(preview.applied).toBe(true); // invalidate by id applies without confirm
  expect((await store.recall(null)).some((h) => h.memory.id === memory.id)).toBe(false);

  const { memory: faded } = await store.remember("stale fact", { importance: 0.03 });
  const archived = await store.faded("user", 0.5);
  expect(archived.some((m) => m.id === faded.id)).toBe(true);
  // now sweep it away
  const sweep = await store.forget({ mode: "sweep", confirm: true });
  expect(sweep.applied).toBe(true);
  expect((await store.recall(null)).some((h) => h.memory.id === faded.id)).toBe(false);
});

test("commit consolidation archives sources and links provenance", async () => {
  const a = await store.remember("Coffee is good", { kind: "preference", entities: ["Coffee"] });
  const b = await store.remember("Tea is good", { kind: "preference", entities: ["Coffee"] });
  const summary = await store.commitConsolidation([a.memory.id, b.memory.id], "Coffee and tea are good");
  expect(summary.kind).toBe("summary");
  expect(summary.status).toBe("active");
  const sources = store.sourcesOf(summary.id).map((m) => m.id).sort();
  expect(sources).toEqual([a.memory.id, b.memory.id].sort());
});

test("entity operations: alias, rename, merge", () => {
  return (async () => {
    await store.remember("Ana lives in Berlin", { entities: ["Ana"] });
    const res = store.addAlias("Ana", "Ana G.");
    expect(res.aliases).toContain("Ana G.");
    const renamed = store.renameEntity("Ana", "Annabelle");
    expect(renamed.entity).toBe("Annabelle");
    // the old name keeps working as an alias
    expect(renamed.aliases).toContain("Ana");
    await store.remember("Other person", { entities: ["Bert"] });
    store.mergeEntities("Annabelle", "Bert");
    const merged = store.explore("Bert", { limit: 5, depth: 1 });
    expect(merged).not.toBeNull();
    expect((merged as any).memories.map((m: any) => m.text)).toContain("Ana lives in Berlin");
  })();
});

test("export is the whole memory, as plain data", async () => {
  await store.remember("x", { entities: ["Y"] });
  const dump = store.export(true);
  expect(dump.version).toBe(1);
  expect((dump.memories as any[]).length).toBeGreaterThan(0);
  const entities = dump.entities as any[];
  expect(entities.some((e) => e.name === "Y")).toBe(true);
});

test("iso/parseTime/looksLikeSecret primitives match Python semantics", () => {
  expect(iso(1_770_000_000)).toBe("2026-02-02T02:40:00Z");
  expect(iso(null)).toBeNull();
  expect(parseTime("2026-03-01")).toBe(Date.UTC(2026, 2, 1) / 1000);
  expect(parseTime("2026-03-01T12:00:00Z")).toBe(Date.UTC(2026, 2, 1, 12) / 1000);
  expect(parseTime(null)).toBeNull();
  expect(() => parseTime("not a date")).toThrow(MemoryStoreError as any);
  expect(looksLikeSecret("My api key is sk-abcd1234")).toBe("an API key");
  expect(looksLikeSecret("plain text")).toBeNull();
  expect(() => refuseSecrets("sk-abcd1234")).toThrow(MemoryStoreError as any);
});

test("faded() and sweep_if_due: auto_sweep archives what faded once per interval", async () => {
  const sweepStore = new MemoryStore(join(dir, "auto.db"), null, () => 1_770_000_000.0, true);
  sweepStore.auto_sweep_scopes = ["user"];
  const remembered = await sweepStore.remember("stale fact", { importance: 0.02 });
  // first remember runs the sweep (never run before) and archives the stale memory
  expect(remembered.created).toBe(true);
  const after = sweepStore.faded("user", 0.05);
  expect(after.some((m) => m.id === remembered.memory.id)).toBe(false); // archived already
  sweepStore.close();
});
