/** Stable, explicit project scope selection — ported from the retired Python memory-mcp (project.py). */
import { execFileSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

/** The scope shared by every worktree of one repository: project:<basename>:<sha256-of-root>. */
export function projectScope(input: string): string {
  const expanded = input.startsWith("~/") ? path.join(process.env.HOME ?? "", input.slice(2)) : input;
  let folder: string;
  try {
    folder = fs.realpathSync(path.resolve(expanded));
  } catch {
    throw new Error(`project path is not a directory: ${input}`);
  }
  if (!fs.statSync(folder).isDirectory()) {
    throw new Error(`project path is not a directory: ${folder}`);
  }
  let root = folder;
  try {
    const stdout = execFileSync("git", ["-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf-8",
      timeout: 5000,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const common = path.resolve(stdout.trim());
    root = path.basename(common) === ".git" ? path.dirname(common) : common;
  } catch {
    // Not a git repository (or git missing): the folder itself is the root.
    root = folder;
  }
  const digest = crypto.createHash("sha256").update(root).digest("hex");
  return `project:${path.basename(root)}:${digest}`;
}
