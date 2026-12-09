import { test, expect, describe } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { TOOLS } from "../src/cli";
import { TOOL_REQUESTS, TOOL_NAMES, makeFixture, pngMagic, htmlScriptsExternal } from "./fixture";

const BY_NAME = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

describe("tools", () => {
  test("every tool has a request", () => {
    expect(new Set(TOOLS.map((t) => t.name))).toEqual(new Set(TOOL_NAMES));
  });

  for (const name of TOOL_NAMES) {
    test(`${name} renders html + png`, async () => {
      const fixture = makeFixture();
      const dataset = name === "generate_imshow_plot" ? fixture.matrix : fixture.csv;
      const tool = BY_NAME[name]!;
      const out = path.join(fixture.folder, "chart");
      const request = TOOL_REQUESTS[name] as Record<string, unknown>;
      const result = await tool.run({
        dataset,
        out,
        title: name,
        png: true,
        ...request,
      } as never);
      const htmlPath = result.html_path as string;
      const imagePath = result.image_path as string;
      expect(fs.existsSync(htmlPath)).toBe(true);
      expect(fs.existsSync(imagePath)).toBe(true);
      const html = fs.readFileSync(htmlPath, "utf8");
      expect(html).toContain("vega.parse");
      expect(htmlScriptsExternal(html)).toBe(false);
      const png = fs.readFileSync(imagePath);
      expect(pngMagic(png)).toBe(true);
      expect(htmlPath.endsWith(".html")).toBe(true);
      expect(imagePath.endsWith(".png")).toBe(true);
    });

    test(`${name} rejects a missing dataset`, async () => {
      const tool = BY_NAME[name]!;
      await expect(tool.run({ dataset: "/tmp/nope-this-file-does-not-exist.csv", out: "/tmp/nope", title: "x", png: false, ...(TOOL_REQUESTS[name] as Record<string, unknown>) } as never))
        .rejects.toThrow(/not found/i);
    });
  }
});

describe("tool behavior", () => {
  test("missing column names the ones that exist", async () => {
    const fixture = makeFixture();
    const tool = BY_NAME.generate_scatter_plot!;
    await expect(tool.run({ dataset: fixture.csv, out: path.join(fixture.folder, "x"), title: "t", png: false, x: "nope", y: "units" } as never))
      .rejects.toThrow(/Column 'nope' is not in the dataset\. Available columns:/);
  });

  test("scatter rejects trendline with a fallback message", async () => {
    const fixture = makeFixture();
    const tool = BY_NAME.generate_scatter_plot!;
    await expect(tool.run({ dataset: fixture.csv, out: path.join(fixture.folder, "x"), title: "t", png: false, x: "price", y: "units", trendline: "ols" } as never))
      .rejects.toThrow(/trendline/);
  });

  test("histogram rejects cumulative avg", async () => {
    const fixture = makeFixture();
    const tool = BY_NAME.generate_histogram_plot!;
    await expect(tool.run({ dataset: fixture.csv, out: path.join(fixture.folder, "x"), title: "t", png: false, x: "price", y: "units", histfunc: "avg", cumulative: true } as never))
      .rejects.toThrow(/cumulative/);
  });

  test("distplot rejects kde with a fallback message", async () => {
    const fixture = makeFixture();
    const tool = BY_NAME.generate_distplot!;
    await expect(tool.run({ dataset: fixture.csv, out: path.join(fixture.folder, "x"), title: "t", png: false, x: "price", curve: "kde" } as never))
      .rejects.toThrow(/kde/);
  });
});
