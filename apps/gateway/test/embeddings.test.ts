/** Unit tests for the embedder wiring: the gateway passes a loadEmbedder factory into the search engine, so the
 *  model loads in the background after the first search (and never blocks a search). */
import { describe, expect, test } from "bun:test";
import { Gateway } from "../src/gateway";
import type { Downstream } from "../src/downstream";
import type { ToolDefinition } from "vulcanus-kit";

function stubDownstream(name: string, tools: ToolDefinition[]): Downstream {
  return {
    name,
    instructions: null,
    tools,
    usesCatalog: false,
    staticCatalog: null,
    connect: async () => true,
    ensureConnection: async () => {},
    loadStatic: async () => false,
    refresh: async () => {},
    call: async () => ({ content: [{ type: "text" as const, text: "ok" }] }),
    close: async () => {},
  } as unknown as Downstream;
}

const T1: ToolDefinition = { name: "one", description: "One tool", inputSchema: { type: "object", properties: {} } };
const T2: ToolDefinition = { name: "two", description: "Two tool", inputSchema: { type: "object", properties: {} } };

describe("embeddings wiring", () => {
  test("the engine warms the embedder in the background after search", async () => {
    const seen: string[] = [];
    let calls = 0;
    const gw = new Gateway(
      {
        mode: "proxy",
        topK: 5,
        maxLoaded: 5,
        useEmbeddings: true,
        deps: {
          loadEmbedder: async () => {
            calls++;
            return {
              embed: async (texts: string[]) => {
                seen.push(...texts);
                return texts.map((t) => (t.startsWith("query:") ? [1, 0] : [0, 1]));
              },
            };
          },
        },
      },
      [stubDownstream("fixture", [T1, T2])],
    );

    // Searching must not block on the load.
    await gw.handleCall("search_tools", { query: "one" }, true);
    await gw.waitForLoad();
    expect(calls).toBe(1);
    await gw.waitForLoad();
    await gw.handleCall("search_tools", { query: "two" }, true);
    await gw.waitForLoad();
    // Observation: summaries were embedded in the background (passage: prefix), one row each.
    expect(seen.filter((t) => t.startsWith("passage:")).length).toBeGreaterThanOrEqual(2);
  });

  test("an unavailable embedder leaves BM25-only search untouched", async () => {
    const gw = new Gateway(
      {
        mode: "proxy",
        topK: 5,
        maxLoaded: 5,
        useEmbeddings: true,
        deps: { loadEmbedder: async () => null },
      },
      [stubDownstream("fixture", [T1, T2])],
    );

    const result = await gw.handleCall("search_tools", { query: "one" }, true);
    const text = (result as { content: { text: string }[] }).content[0]!.text;
    expect(text).toContain("one");
  });
});
