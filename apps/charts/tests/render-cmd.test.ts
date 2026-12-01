import { test, expect, describe } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { cliMain } from "../src/cli";

function fixtureFolder(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "vulcanus-render-"));
}

function writeFixtureSpec(folder: string, spec: object): string {
  const file = path.join(folder, "spec.json");
  fs.writeFileSync(file, JSON.stringify(spec));
  return file;
}

describe("render --spec", () => {
  test("inlines local CSV data.url and renders offline HTML + PNG", async () => {
    const folder = fixtureFolder();
    fs.writeFileSync(path.join(folder, "data.csv"), "month,units\njan,10\nfeb,14\n");
    const specFile = writeFixtureSpec(folder, {
      width: 400,
      height: 300,
      data: { url: "./data.csv" },
      mark: "bar",
      encoding: { x: { field: "month", type: "nominal" }, y: { field: "units", type: "quantitative" } },
    });
    const out = path.join(folder, "spec-out");
    const code = await cliMain(["render", "--spec", specFile, "--out", out, "--png"]);
    expect(code).toBe(0);
    const html = fs.readFileSync(`${out}.html`, "utf8");
    expect(html).toContain("vega.parse");
    expect(fs.readFileSync(`${out}.png`).slice(0, 4).toString("hex")).toBe("89504e47");
  });

  test("rejects remote URLs with a clear error", async () => {
    const folder = fixtureFolder();
    const specFile = writeFixtureSpec(folder, { data: { url: "https://example.com/data.csv" } });
    const code = await cliMain(["render", "--spec", specFile, "--out", path.join(folder, "bad")]);
    expect(code).toBe(1);
  });

  test("rejects missing spec", async () => {
    const folder = fixtureFolder();
    const code = await cliMain(["render", "--spec", path.join(folder, "nope.json")]);
    expect(code).toBe(1);
  });

  test("requires --spec", async () => {
    const code = await cliMain(["render"]);
    expect(code).toBe(2);
  });

  test("rejects a spec that is not JSON", async () => {
    const folder = fixtureFolder();
    const specFile = path.join(folder, "bad.json");
    fs.writeFileSync(specFile, "{ not json");
    const code = await cliMain(["render", "--spec", specFile]);
    expect(code).toBe(1);
  });
});

describe("CLI contract", () => {
  test("list prints tools + render", async () => {
    const code = await cliMain(["list"]);
    expect(code).toBe(0);
  });

  test("unknown command exits 2", async () => {
    const code = await cliMain(["not-a-tool"]);
    expect(code).toBe(2);
  });

  test("catalog emits JSON envelope", async () => {
    const code = await cliMain(["catalog"]);
    expect(code).toBe(0);
  });
});
