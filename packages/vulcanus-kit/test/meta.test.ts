import { expect, test, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMeta, readMetaValue, writeMetaValue, ensureMeta } from "../src/meta";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "vulcanus-meta-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("openMeta creates the file's parent directory and the table", () => {
  const db = openMeta(join(dir, "nested", "memory.db"));
  expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='meta'").get()).toBeTruthy();
  db.close();
});

test("write then read returns the value", () => {
  const db = openMeta(join(dir, "memory.db"));
  writeMetaValue(db, "last_sweep", "1729");
  expect(readMetaValue(db, "last_sweep")).toBe("1729");
  db.close();
});

test("writing the same key overwrites it", () => {
  const db = openMeta(join(dir, "memory.db"));
  writeMetaValue(db, "k", "1");
  writeMetaValue(db, "k", "2");
  expect(readMetaValue(db, "k")).toBe("2");
  db.close();
});

test("an unknown key reads as null", () => {
  const db = openMeta(join(dir, "memory.db"));
  expect(readMetaValue(db, "never-written")).toBeNull();
  db.close();
});

test("ensureMeta is idempotent on an already-created table", () => {
  const db = new Database(join(dir, "memory.db"));
  ensureMeta(db);
  ensureMeta(db);
  writeMetaValue(db, "k", "2");
  expect(readMetaValue(db, "k")).toBe("2");
  db.close();
});
