import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectScope } from "../src/project";

const pythonBin = join(__dirname, "..", "..", "memory-mcp", ".venv", "bin", "python");

describe("project scope parity with Python", () => {
  test("same output for a non-git folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "vulcanus-project-"));
    const py = execFileSync(
      pythonBin,
      ["-c", "from memory_mcp.project import project_scope; import sys; print(project_scope(sys.argv[1]))", dir],
      { encoding: "utf-8" },
    ).trim();
    expect(projectScope(dir)).toBe(py);
  });

  test("same output for a git repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "vulcanus-git-"));
    execFileSync("git", ["init"], { cwd: dir, stdio: ["pipe", "pipe", "pipe"] });
    mkdirSync(join(dir, "subdir"), { recursive: true });
    const py = execFileSync(
      pythonBin,
      ["-c", "from memory_mcp.project import project_scope; import sys; print(project_scope(sys.argv[1]))", join(dir, "subdir")],
      { encoding: "utf-8" },
    ).trim();
    expect(projectScope(join(dir, "subdir"))).toBe(py);
  });

  test("same output for a linked worktree", () => {
    const parent = mkdtempSync(join(tmpdir(), "vulcanus-worktree-parent-"));
    const wtRoot = mkdtempSync(join(tmpdir(), "vulcanus-worktree-"));
    execFileSync("git", ["init"], { cwd: parent, stdio: ["pipe", "pipe", "pipe"] });
    execFileSync("git", ["-C", parent, "config", "user.email", "t@t"], { stdio: ["pipe", "pipe", "pipe"] });
    execFileSync("git", ["-C", parent, "config", "user.name", "t"], { stdio: ["pipe", "pipe", "pipe"] });
    execFileSync("git", ["-C", parent, "commit", "--allow-empty", "-m", "init"], { stdio: ["pipe", "pipe", "pipe"] });
    execFileSync("git", ["-C", parent, "worktree", "add", wtRoot], { stdio: ["pipe", "pipe", "pipe"] });
    const py = execFileSync(
      pythonBin,
      ["-c", "from memory_mcp.project import project_scope; import sys; print(project_scope(sys.argv[1]))", wtRoot],
      { encoding: "utf-8" },
    ).trim();
    expect(projectScope(wtRoot)).toBe(py);
  });
});
