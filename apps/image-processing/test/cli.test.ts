/** The command line contract: list, help, exit codes, one JSON line; ONNX Runtime writes no telemetry files. */
import { expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { discScene, tempDir } from "./support.ts";

const ENTRY = path.join(import.meta.dir, "..", "src", "index.ts");

function cli(args: string[], env: Record<string, string | undefined> = process.env) {
  const done = Bun.spawnSync(["bun", ENTRY, ...args], { env, stdout: "pipe", stderr: "pipe" });
  return { code: done.exitCode, stdout: done.stdout.toString(), stderr: done.stderr.toString() };
}

test("list, help and calling it wrongly", () => {
  const list = cli(["list"]);
  expect(list.code).toBe(0);
  expect(list.stdout).toContain("remove_background");
  expect(cli(["remove_background", "--help"]).stdout).toContain("--image-file");
  expect(cli(["remove_background"]).code).toBe(2);
  expect(cli(["remove_background", "--image-file", "x.jpg", "--output-file", "x.jpg"]).code).toBe(2);
  expect(cli(["nope"]).code).toBe(2);
  const missing = cli(["remove_background", "--image-file", path.join(tempDir(), "missing.png")]);
  expect(missing.code).toBe(1);
  expect(missing.stdout).toBe("");
  expect(missing.stderr).toContain("no file");
});

test("one JSON line, and ONNX Runtime writes no telemetry files", async () => {
  if (process.platform === "win32") return;
  const dir = tempDir();
  const photo = path.join(dir, "disc.jpg");
  await discScene(photo);
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  // An empty home, so any telemetry file is new; the model still comes from the real cache.
  const hub = process.env.HF_HUB_CACHE ?? path.join(process.env.HF_HOME ?? path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), "huggingface"), "hub");
  const { ORT_DISABLE_TELEMETRY: _, ...env } = process.env;
  const done = cli(["remove_background", "--image-file", photo], { ...env, HOME: home, HF_HUB_CACHE: hub });
  expect(done.code).toBe(0);
  const result = JSON.parse(done.stdout.trim());
  expect(result.output_file).toBe(path.join(dir, "disc_cutout.png"));
  expect(result.foreground_fraction).toBeGreaterThan(0.15);
  expect(result.foreground_fraction).toBeLessThan(0.35);
  const found = fs.readdirSync(home, { recursive: true }).map(String).filter((p) => p.includes("onnxruntime") || path.basename(p) === "deviceid");
  expect(found).toEqual([]);
}, 120_000);
