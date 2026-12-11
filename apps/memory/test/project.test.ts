/** Project scopes: project:<root name>:<sha256 of the root's real path>, where the root is the repository's
 * main working tree (so every worktree and subfolder of one repository shares a scope), or the folder itself
 * outside git. The same rules as the retired Python port, so scopes saved by it still match. */
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { projectScope } from "../src/project";

const git = (...args: string[]) => execFileSync("git", args, { stdio: ["pipe", "pipe", "pipe"] });
const scopeOf = (root: string) => {
  const real = realpathSync(root);
  return `project:${basename(real)}:${createHash("sha256").update(real).digest("hex")}`;
};

describe("project scope", () => {
  test("a folder outside git is its own root", () => {
    const dir = mkdtempSync(join(tmpdir(), "vulcanus-project-"));
    expect(projectScope(dir)).toBe(scopeOf(dir));
  });

  test("a subfolder of a repository shares the repository's scope", () => {
    const dir = mkdtempSync(join(tmpdir(), "vulcanus-git-"));
    git("init", dir);
    mkdirSync(join(dir, "subdir"), { recursive: true });
    expect(projectScope(join(dir, "subdir"))).toBe(scopeOf(dir));
  });

  test("a linked worktree shares the main repository's scope", () => {
    const parent = mkdtempSync(join(tmpdir(), "vulcanus-worktree-parent-"));
    const worktree = join(mkdtempSync(join(tmpdir(), "vulcanus-worktree-")), "wt");
    git("init", parent);
    git("-C", parent, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init");
    git("-C", parent, "worktree", "add", worktree);
    expect(projectScope(worktree)).toBe(scopeOf(parent));
  });

  test("a missing folder is refused", () => {
    expect(() => projectScope(join(tmpdir(), "vulcanus-no-such-folder-x"))).toThrow(/not a directory/);
  });
});
