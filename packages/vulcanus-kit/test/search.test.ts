import { expect, test } from "bun:test";
import { HybridSearch, tokens, keywords, RRF_K } from "../src/search";

interface ParityFixture {
  texts: string[];
  queries: string[];
  results: Record<string, [number, number][]>;
  tokens_sample: Record<string, string[]>;
  keywords_sample: Record<string, string[]>;
}

const fixture = (await Bun.file(new URL("../fixtures/search-parity.json", import.meta.url)).json()) as ParityFixture;

test("tokens match the Python implementation", () => {
  for (const [text, expected] of Object.entries(fixture.tokens_sample)) {
    expect(tokens(text as string)).toEqual(expected);
  }
});

test("keywords match the Python implementation", () => {
  for (const [query, expected] of Object.entries(fixture.keywords_sample)) {
    expect(keywords(query as string)).toEqual(expected);
  }
});

test("BM25 fusion matches the Python implementation exactly", async () => {
  const engine = new HybridSearch(fixture.texts as string[], false);
  for (const [query, expected] of Object.entries(fixture.results)) {
    const got = await engine.search(query as string, 5);
    expect(got.length).toBe((expected as [number, number][]).length);
    for (let i = 0; i < got.length; i++) {
      const [idx, score] = got[i]!;
      const [expectedIdx, expectedScore] = (expected as [number, number][])[i]!;
      expect(idx).toBe(expectedIdx);
      expect(score).toBeCloseTo(expectedScore, 12);
    }
  }
});

test("empty query and unmatched query return nothing", async () => {
  const engine = new HybridSearch(fixture.texts as string[], false);
  expect(await engine.search("", 5)).toEqual([]);
  expect(await engine.search("xyz", 5)).toEqual([]);
});

test("an embedder votes for every text; BM25 votes only for matched texts", async () => {
  const texts = ["alpha search alpha", "beta search beta", "gamma search gamma"];
  // Deterministic stand-in: the query embeds to [1,0,0]; every passage to the same vector.
  const embedder = {
    async embed(texts: string[]) {
      return texts.map(() => (texts.length === 1 ? [1, 0, 0] : [0.5, 0.6, 0]));
    },
  };
  const engine = new HybridSearch(texts, true, texts, {
    loadEmbedder: async () => embedder,
  });
  engine.warm();
  await engine.waitForLoad();
  // Embeddings loaded in the background; the query dot product is the same for all three texts.
  const got = await engine.search("alpha", 3);
  // All three texts get a fused vote from the embeddings (ranks 0, 1, 2 by stable index order);
  // BM25 votes only for the text it matched ("alpha" -> text 0).
  expect(got.map(([i]) => i)).toEqual([0, 1, 2]);
  expect(got[0]![1]).toBeGreaterThan(got[1]![1]);
  expect(got[1]![1]).toBeGreaterThan(got[2]![1]);
});

test("embeddings stay optional: without a loader, search still works", async () => {
  const engine = new HybridSearch(["some words here", "other words there"], true);
  const got = await engine.search("words", 2);
  expect(got.length).toBeGreaterThan(0);
});
