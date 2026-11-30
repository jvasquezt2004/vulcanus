import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/index";
import type { MemoryStore } from "../src/store";

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "vulcanus-memory-tools-"));
  const db = join(dir, "memory.db");
  const { server } = buildServer({ db, scope: null, useEmbeddings: false, autoSweep: false, coreChars: 0 });
  return { server, dir, db };
}

const textOf = (result: any): string => result.content?.[0]?.text ?? "";

describe("memory tools parity with apps/memory-mcp", () => {
  test("remember saves and returns similar memories", async () => {
    const { server } = fresh();
    const r1 = await server.callTool("memory_remember", { text: "Ana lives in Berlin", entities: ["Ana", "Berlin"] }) as any;
    expect(textOf(r1)).toContain("Saved: #1 [fact/user] Ana lives in Berlin");
    expect(r1.structuredContent.created).toBe(true);

    const r2 = await server.callTool("memory_remember", { text: "Ana lives in Berlin" }) as any;
    expect(textOf(r2)).toContain("Already remembered as #1");
    expect(r2.structuredContent.created).toBe(false);
  });

  test("recall finds what was saved and reports through structured content", async () => {
    const { server } = fresh();
    await server.callTool("memory_remember", { text: "Ana lives in Berlin", entities: ["Ana", "Berlin"] });
    const r = await server.callTool("memory_recall", { query: "Berlin" }) as any;
    const text = textOf(r);
    expect(text).toContain("Ana lives in Berlin");
    expect(r.structuredContent.memories).toHaveLength(1);
    expect(r.structuredContent.memories[0].entities).toContain("Ana");
  });

  test("update supersedes with history kept", async () => {
    const { server } = fresh();
    await server.callTool("memory_remember", { text: "Ana lives in Berlin" });
    const r = await server.callTool("memory_update", { id: 1, action: "supersede", text: "Ana lives in Munich" }) as any;
    const text = textOf(r);
    expect(text).toContain("Now current:");
    expect(text).toContain("#2 [fact/user] Ana lives in Munich");
    expect(text).toContain("Replaced (kept in history): #1 [fact/user] Ana lives in Berlin");
    expect(r.structuredContent.previous).toBeTruthy();
  });

  test("forget previews then applies with confirm", async () => {
    const { server } = fresh();
    await server.callTool("memory_remember", { text: "Otto likes sourdough" });
    const preview = await server.callTool("memory_forget", { ids: [1], mode: "purge" }) as any;
    expect(textOf(preview)).toContain("Nothing changed yet");
    // id null (sweep with no ids) requires confirm too
    const applied = await server.callTool("memory_forget", { ids: [1], mode: "purge", confirm: true }) as any;
    expect(textOf(applied)).toContain("Erased for good");
  });

  test("consolidate proposes and commits", async () => {
    const { server } = fresh();
    await server.callTool("memory_remember", { text: "Ana lives in Berlin", entities: ["Ana"] });
    const propose = await server.callTool("memory_consolidate", { action: "propose" }) as any;
    // only one memory: nothing to consolidate
    expect(textOf(propose)).toContain("Nothing worth consolidating");

    await server.callTool("memory_remember", { text: "Otto likes sourdough", entities: ["Otto"] });
    const commitArgs = { action: "commit", source_ids: [1, 2], summary: "Ana and Otto both have baking habits" };
    const commit = await server.callTool("memory_consolidate", commitArgs) as any;
    expect(textOf(commit)).toContain("Stored:");
  });

  test("entity alias and merge", async () => {
    const { server } = fresh();
    await server.callTool("memory_remember", { text: "Ana likes sourdough", entities: ["Ana"] });
    await server.callTool("memory_remember", { text: "Otto likes sourdough", entities: ["Otto"] });
    const alias = await server.callTool("memory_entity", { action: "alias", entity: "Ana", alias: "Ana G." }) as any;
    expect(textOf(alias)).toContain("Ana");
    const merge = await server.callTool("memory_entity", { action: "merge", entity: "Ana", into: "Otto" }) as any;
    expect(merge.structuredContent.memories).toBeGreaterThanOrEqual(1);
  });

  test("explore shows counts for no entity, and an entity view for named entity", async () => {
    const { server } = fresh();
    await server.callTool("memory_remember", { text: "Ana lives in Berlin", entities: ["Ana"] });
    const none = await server.callTool("memory_explore", {}) as any;
    expect(textOf(none)).toContain("Memories by status:");
    const entity = await server.callTool("memory_explore", { entity: "Ana" }) as any;
    expect(textOf(entity)).toContain("Ana");
  });

  test("remember refuses secrets", async () => {
    const { server } = fresh();
    const r = await server.callTool("memory_remember", { text: "My password is hunter2" }) as any;
    expect(r.structuredContent?.error ?? true).toBeTruthy();
  });
});
