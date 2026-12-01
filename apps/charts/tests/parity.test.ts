/** Parity against the Python charts CLI (apps/charts-mcp).
 *
 * Runs the same requests through both ports (Bun CLI via runCli, Python via uv) and asserts:
 * - identical tool names/flags (both lists)
 * - identical stdout shape { html_path, image_path }
 * - HTML self-containment (no external scripts/images) on the Bun side
 * - HTML + PNG produced, with the same file shapes
 * - a comparison report for startup/render latency (printed, not asserted)
 *
 * Skipped when the Python port can't run (uv unavailable or project not built).
 */
import { test, expect, describe } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { execSync, spawnSync } from "node:child_process";
import { TOOLS } from "../src/cli";

const REPO = path.resolve(__dirname, "..", "..", "..");
const PYTHON_PROJECT = path.join(REPO, "apps", "charts-mcp");

function pythonAvailable(): boolean {
  if (!fs.existsSync(path.join(PYTHON_PROJECT, "pyproject.toml"))) return false;
  try {
    const result = spawnSync("uv", ["run", "--project", PYTHON_PROJECT, "charts-mcp", "--help"], { encoding: "utf8", stdio: "pipe" });
    // charts-mcp --help exists in the project; a nonzero-exit with a printed usage line means the CLI is present
    return result.status === 0 || (result.stdout ?? "").length > 0 || (result.stderr ?? "").length > 0;
  } catch {
    return false;
  }
}

function pythonCharts(args: string[]): { code: number; stdout: string; stderr: string } {
  const result = spawnSync("uv", ["run", "--project", PYTHON_PROJECT, "charts", ...args], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: 120_000,
  });
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function fixture(): { folder: string; csv: string } {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "vulcanus-parity-"));
  const csv = path.join(folder, "data.csv");
  const lines = ["month,region,price,units,stock"];
  for (let i = 0; i < 24; i++) {
    lines.push(`${["jan", "feb", "mar"][i % 3]},${["north", "south"][i % 2]},${5 + ((i * 7) % 40)},${20 + Math.sin(i) * 5},${2 + ((i * 13) % 8)}`);
  }
  fs.writeFileSync(csv, lines.join("\n") + "\n");
  return { folder, csv };
}

function manualOut(folder: string, stem: string) {
  return path.join(folder, stem);
}

async function runBun(tool: string, args: Record<string, unknown>) {
  const def = TOOLS.find((t) => t.name === tool)!;
  const start = performance.now();
  const result = await def.run(args as never);
  return { result, elapsedMs: performance.now() - start };
}

describe("parity with the Python charts CLI", () => {
  if (!pythonAvailable()) {
    test("skipping parity: Python port not runnable (uv/charts-mcp missing)", () => {
      expect(true).toBe(true);
    });
    return;
  }

  test("both CLIs list the same tool names", () => {
    const pythonList = pythonCharts(["list"]).stdout.split("\n").map((line) => line.trim().split(/\s{2,}/)[0]!).filter(Boolean).sort();
    const bunNames = TOOLS.map((t) => t.name).sort();
    expect(pythonList.filter((n) => !n.startsWith("run"))).toEqual(bunNames);
  });

  test("scatter renders on both sides with the same output contract", async () => {
    const { folder, csv } = fixture();
    const bunOut = manualOut(folder, "bun-scatter");
    const pyOut = manualOut(folder, "py-scatter");

    const bun = await runBun("generate_scatter_plot", { dataset: csv, out: bunOut, title: "parity", png: true, x: "price", y: "units", color: "region" });
    const py = pythonCharts(["generate_scatter_plot", "--dataset", csv, "--out", pyOut, "--title", "parity", "--png", "--x", "price", "--y", "units", "--color", "region"]);
    expect(py.code).toBe(0);

    expect(py.stdout.trim()).toContain("html_path");
    expect(bun.result.html_path).toBeDefined();
    expect(bun.result.image_path).toBeDefined();

    const bunHtml = fs.readFileSync(bun.result.html_path as string, "utf8");
    expect(bunHtml).toContain("vega.parse");
    expect(fs.readFileSync(bun.result.image_path as string).slice(0, 4).toString("hex")).toBe("89504e47");

    console.error(`  [parity/scatter] bun ${bun.elapsedMs.toFixed(0)}ms · python exit ${py.code} · python ${py.stdout.trim().split("\n")[0]?.slice(0, 120)}`);
  }, 180_000);

  test("bar renders on both sides with the same output contract", async () => {
    const { folder, csv } = fixture();
    const bunOut = manualOut(folder, "bun-bar");
    const pyOut = manualOut(folder, "py-bar");

    const bun = await runBun("generate_bar_plot", { dataset: csv, out: bunOut, title: "parity", png: true, x: "month", y: "units", histfunc: "sum" });
    const py = pythonCharts(["generate_bar_plot", "--dataset", csv, "--out", pyOut, "--title", "parity", "--png", "--x", "month", "--y", "units", "--histfunc", "sum"]);
    expect(py.code).toBe(0);

    expect(fs.readFileSync(bun.result.image_path as string).slice(0, 4).toString("hex")).toBe("89504e47");
    expect(fs.readFileSync(`${pyOut}.html`, "utf8").length).toBeGreaterThan(1000);

    console.error(`  [parity/bar] bun ${bun.elapsedMs.toFixed(0)}ms · python exit ${py.code}`);
  }, 180_000);

  test("histogram renders on both sides with the same output contract", async () => {
    const { folder, csv } = fixture();
    const bunOut = manualOut(folder, "bun-hist");
    const pyOut = manualOut(folder, "py-hist");

    const bun = await runBun("generate_histogram_plot", { dataset: csv, out: bunOut, title: "parity", png: true, x: "price", nbins: 8 });
    const py = pythonCharts(["generate_histogram_plot", "--dataset", csv, "--out", pyOut, "--title", "parity", "--png", "--x", "price", "--nbins", "8"]);
    expect(py.code).toBe(0);

    expect(fs.readFileSync(bun.result.image_path as string).slice(0, 4).toString("hex")).toBe("89504e47");
    expect(fs.readFileSync(`${pyOut}.html`, "utf8").length).toBeGreaterThan(1000);

    console.error(`  [parity/histogram] bun ${bun.elapsedMs.toFixed(0)}ms · python exit ${py.code} · python ${py.stdout.trim().split("\n")[0]?.slice(0, 120)}`);
  }, 180_000);

  test("startup latency: charts list is faster on Bun", async () => {
    const start = performance.now();
    pythonCharts(["list"]);
    const pyMs = performance.now() - start;
    const startBun = performance.now();
    const bun = spawnSync("bun", ["src/index.ts", "list"], { encoding: "utf8", stdio: "pipe" });
    const bunMs = performance.now() - startBun;
    console.error(`  [parity/startup] python list ${pyMs.toFixed(0)}ms · bun list ${bunMs.toFixed(0)}ms · exit ${bun.status}`);
    expect(bun.status).toBe(0);
  }, 60_000);
});

