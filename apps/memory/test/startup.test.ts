import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(appRoot, "test", "fixtures", "python");

test("startup-context prints the bytes the Python port printed for the same memory.db", () => {
  const db = join(mkdtempSync(join(tmpdir(), "vulcanus-startup-")), "memory.db");
  copyFileSync(join(FIXTURE, "memory.db"), db);
  const bunOut = execFileSync(
    process.execPath,
    ["run", join(appRoot, "src", "index.ts"), "--memory-db", db, "--no-embeddings", "--startup-context"],
    { encoding: "utf-8" },
  );
  expect(bunOut).toBe(readFileSync(join(FIXTURE, "startup-context.txt"), "utf-8"));
});
