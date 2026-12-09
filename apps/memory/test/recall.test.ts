import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, type Embedder } from "../src/store";
import { MiniLmEmbedder } from "../src/embedder";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vulcanus-recall-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A fixed, deterministic embedder: text → row. */
function stubEmbedder(vectors: Record<string, number[]>): Embedder {
  return {
    start: () => {},
    embed: async (texts: string[]) => texts.map((t) => vectors[t] ?? [0, 0]),
  };
}

test("semantic hits fuse with lexical hits via RRF and rank by relevance", async () => {
  const vectors: Record<string, number[]> = {
    "Ana lives in Berlin": [1, 0],
    "Otto likes sourdough": [0, 1],
    "Ana works at Vulcanus": [1, 0],
    Berlin: [1, 0],
  };
  const store = new MemoryStore(join(dir, "memory.db"), stubEmbedder(vectors));
  try {
    await store.remember("Ana lives in Berlin", { entities: ["Ana"] });
    await store.remember("Otto likes sourdough", { entities: ["Otto"] });
    await store.remember("Ana works at Vulcanus", { entities: ["Ana"] });

    const hits = await store.recall("Berlin", { hops: 0 });
    const texts = hits.map((h) => h.memory.text);
    expect(texts).toContain("Ana lives in Berlin");
    // "Ana works at Vulcanus" shares the query's vector but not the keyword: ranked second by RRF
    expect(texts.indexOf("Ana works at Vulcanus")).toBe(1);
    expect(texts).not.toContain("Otto likes sourdough");
    // the direct hit is ranked by RRF fusion weight, not just cosine
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
  } finally {
    store.close();
  }
});

test("memories saved before the model loads get their vector on the next call", async () => {
  let calls = 0;
  let mode: "loading" | "ready" = "loading";
  const embedder: Embedder = {
    start: () => {},
    embed: async (texts) => {
      calls++;
      if (mode === "loading") return null;
      return texts.map(() => [0.707, 0.707]);
    },
  };
  const store = new MemoryStore(join(dir, "memory.db"), embedder);
  try {
    const { memory } = await store.remember("Pending text");
    expect(store.pendingEmbeddings()).toBe(1);
    // make the model "ready" and trigger the backfill with a recall
    mode = "ready";
    await store.recall("Pending", { scope: ["user"], hops: 0 });
    expect(store.pendingEmbeddings()).toBe(0);
    // read the backfilled vector back
    const blob = (store as any).handle
      .prepare("SELECT embedding FROM memories WHERE id = ?")
      .get(memory.id).embedding;
    const vector = (store as any).rowToVector({ id: memory.id, embedding: blob });
    expect(vector![0]).toBeCloseTo(0.707, 3);
    expect(vector![1]).toBeCloseTo(0.707, 3);
    expect(calls).toBeGreaterThanOrEqual(2);
  } finally {
    store.close();
  }
});

test("the MiniLM embedder returns null while loading and never blocks on the download", async () => {
  const fake = {
    async embed(texts: string[]) {
      return texts.map(() => [1, 0]);
    },
  };
  const stuckLoader = () => new Promise<null>(() => {});
  const embedder = new MiniLmEmbedder({ cacheDir: dir, load: stuckLoader });
  embedder.start(); // fire-and-forget: no await, no download
  const t0 = Date.now();
  const out = await embedder.embed(["anything"]);
  expect(out).toBeNull();
  expect(Date.now() - t0).toBeLessThan(1000); // never blocked on the download

  // And when the loader resolves, vectors flow.
  const ready = new MiniLmEmbedder({ cacheDir: dir, load: async () => fake });
  ready.start();
  for (let i = 0; i < 200 && ready.readyExtractor === null; i++) await new Promise((r) => setTimeout(r, 5));
  expect(ready.readyExtractor).not.toBeNull();
  await expect(ready.embed(["a", "b"])).resolves.toEqual([[1, 0], [1, 0]]);
});
