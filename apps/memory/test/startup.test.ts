import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const pythonBin = join(appRoot, "..", "memory-mcp", ".venv", "bin", "python");
const fixtureScript = join(appRoot, "test", "fixtures", "make_python_db.py");

test("startup-context prints identical bytes from Python and Bun", () => {
  const dir = mkdtempSync(join(tmpdir(), "vulcanus-startup-"));
  const db = join(dir, "memory.db");
  const expected = join(dir, "expected.json");
  execFileSync(pythonBin, [fixtureScript, db, expected], { stdio: ["pipe", "pipe", "pipe"] });

  const pythonOut = execFileSync(
    join(appRoot, "..", "memory-mcp", ".venv", "bin", "memory-mcp"),
    ["--memory-db", db, "--no-embeddings", "--startup-context"],
    { encoding: "utf-8" },
  );
  const bunOut = execFileSync(
    "bun",
    ["run", join(appRoot, "src", "index.ts"), "--memory-db", db, "--no-embeddings", "--startup-context"],
    { encoding: "utf-8" },
  );
  expect(bunOut).toBe(pythonOut);
});
