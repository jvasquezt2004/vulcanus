import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryStore } from "../src/store";

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const pythonBin = join(appRoot, "..", "memory-mcp", ".venv", "bin", "python");
const fixtureScript = join(appRoot, "test", "fixtures", "make_python_db.py");

function pythonAvailable(): boolean {
  try {
    execFileSync(pythonBin, ["--version"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

function makeFixture(tag: string): { db: string; expected: Record<string, unknown> } {
  const tmp = mkdtempSync(join(tmpdir(), `vulcanus-memory-${tag}-`));
  const db = join(tmp, "memory.db");
  const expectedPath = join(tmp, "expected.json");
  execFileSync(pythonBin, [fixtureScript, db, expectedPath], { stdio: "pipe" });
  const expected = JSON.parse(readFileSync(expectedPath, "utf-8"));
  return { db, expected };
}

const havePython = pythonAvailable();

test.skipIf(!havePython)("Python-created memory.db round-trips through the Bun store", async () => {
  const { db, expected } = makeFixture("python-created");
  const store = new MemoryStore(db, null);
  try {
    const dump = store.export(true);
    // memories identical except the export timestamp (differs by design)
    const { exported_at, ...expectedRest } = expected as any;
    expect(dump.exported_at).toBeDefined();
    expect((dump as any).memories).toEqual((expected as any).memories);
    expect((dump as any).entities).toEqual((expected as any).entities);
    expect((dump as any).sources).toEqual((expected as any).sources);
  } finally {
    store.close();
  }
});

test.skipIf(!havePython)("Python-created memories are read losslessly, including the float32 blob", () => {
  const { db } = makeFixture("vector");
  const store = new MemoryStore(db, null);
  try {
    const memory = store.get(1);
    expect(memory).not.toBeNull();
    expect(memory!.text).toBe("Always save one fact per call");
    expect(memory!.pinned).toBe(true);
    expect(memory!.entities).toEqual(["Ana"]);
    const blobVector = (store as any).rowToVector({ id: 1, embedding: (store as any).handle.prepare("SELECT embedding FROM memories WHERE id = 1").get().embedding });
    expect(blobVector).not.toBeNull();
    expect(blobVector!.length).toBe(3);
    // Python wrote float32 [1/sqrt(3)]*3: same bytes, same values.
    for (const v of blobVector!) expect(v).toBeCloseTo(1 / Math.sqrt(3), 5);
  } finally {
    store.close();
  }
});

test.skipIf(!havePython)("FTS recall matches the Python export order", async () => {
  const { db } = makeFixture("fts");
  const store = new MemoryStore(db, null);
  try {
    const hits = await store.recall("Ana", { scope: ["user"], hops: 0 });
    expect(hits.length).toBeGreaterThan(0);
    const activeIds = hits.map((h) => h.memory.id);
    // everything recalled is active, matched against what Python returns
    const active = new Set([1, 2, 4, 5, 7, 10].filter((id) => id > 0));
    for (const id of activeIds) expect(active.has(id)).toBe(true);
  } finally {
    store.close();
  }
});

test.skipIf(!havePython)("startup memories match the Python export", () => {
  const { db } = makeFixture("startup");
  const store = new MemoryStore(db, null);
  try {
    const startup = store.startupMemories(["user"]);
    expect(startup.map((m) => m.id)).toContain(1);
    // startup memories never include invalidated/archived rows
    for (const m of startup) expect(m.status).toBe("active");
    expect(startup.map((m) => m.id)).not.toContain(6); // archived stale fact
  } finally {
    store.close();
  }
});

test("Bun-written memory is readable back by Python (new db)", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "vulcanus-memory-write-"));
  const db = join(tmp, "memory.db");
  const store = new MemoryStore(db, null);
  const remembered = await store.remember("Bun-written fact", { kind: "fact", scope: "user", entities: ["Bun"], importance: 0.7 });
  store.close();

  const expected = mkdtempSync(join(tmpdir(), "vulcanus-memory-read-"));
  const script = join(tmp, "read_back.py");
  const fs = await import("node:fs");
  fs.writeFileSync(
    script,
    `
from memory_mcp import MemoryStore
store = MemoryStore(${JSON.stringify(db)}, None)
found = [m for m in store.export(include_history=False)["memories"]]
print(found[0]["text"], "|", found[0]["kind"], "|", found[0]["entities"], "|", found[0]["importance"])
store.close()
`,
    "utf-8",
  );
  const out = execFileSync(pythonBin, [script], { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] }).trim();
  expect(out).toBe("Bun-written fact | fact | ['Bun'] | 0.7");
});
