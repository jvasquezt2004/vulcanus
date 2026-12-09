/** Unit tests for the legacy in-window bookkeeping without a wire. */
import { describe, expect, test } from "bun:test";
import { Gateway } from "../src/gateway";
import type { Downstream } from "../src/downstream";
import type { ToolDefinition } from "vulcanus-kit";

function stubDownstream(name: string, tools: ToolDefinition[]): Downstream {
  const d = {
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
  return d;
}

function makeGateway(tools: ToolDefinition[], maxLoaded: number, mode: "both" | "dynamic" | "proxy" = "dynamic"): Gateway {
  return new Gateway(
    { mode, topK: 5, maxLoaded, useEmbeddings: false },
    [stubDownstream("fixture", tools)],
  );
}

const T1: ToolDefinition = { name: "one", description: "One tool", inputSchema: { type: "object", properties: {} } };
const T2: ToolDefinition = { name: "two", description: "Two tool", inputSchema: { type: "object", properties: {} } };
const T3: ToolDefinition = { name: "three", description: "Three tool", inputSchema: { type: "object", properties: {} } };

describe("the legacy in-window tools", () => {
  test("search loads a tool into the window; visible() lists it", async () => {
    const gw = makeGateway([T1, T2], 10);
    const before = gw.visible(false).map((t) => t.name);
    expect(before).not.toContain("fixture__one");

    await gw.handleCall("search_tools", { query: "one tool" }, false);
    const after = gw.visible(false).map((t) => t.name);
    expect(after.some((n) => n.endsWith("one"))).toBe(true);
  });

  test("the window evicts the least-recently-used tool", async () => {
    const gw = makeGateway([T1, T2, T3], 2);
    await gw.handleCall("search_tools", { query: "one two" }, false);
    let names = gw.visible(false).map((t) => t.name);
    expect(names.filter((n) => n.startsWith("fixture__")).length).toBe(2);

    // Search again for the third tool: the oldest loaded entry must leave.
    await gw.handleCall("search_tools", { query: "three tool" }, false);
    names = gw.visible(false).map((t) => t.name);
    const loaded = names.filter((n) => n.startsWith("fixture__"));
    expect(loaded.length).toBe(2);
    expect(loaded.some((n) => n.endsWith("three"))).toBe(true);
  });

  test("modern connections never gain a window", async () => {
    const gw = makeGateway([T1, T2], 10, "both");
    await gw.handleCall("search_tools", { query: "one tool" }, true);
    const modernNames = gw.visible(true).map((t) => t.name);
    expect(modernNames.find((n) => n.startsWith("fixture__"))).toBeUndefined();
  });
});
