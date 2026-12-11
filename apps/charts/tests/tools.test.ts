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

  test("histogram rejects cumulative avg", async () => {
    const fixture = makeFixture();
    const tool = BY_NAME.generate_histogram_plot!;
    await expect(tool.run({ dataset: fixture.csv, out: path.join(fixture.folder, "x"), title: "t", png: false, x: "price", y: "units", histfunc: "avg", cumulative: true } as never))
      .rejects.toThrow(/cumulative/);
  });

  /** Run a tool without a PNG and return the spec embedded in its HTML. */
  async function specOf(name: string, request: Record<string, unknown>, dataset?: string): Promise<Record<string, any>> {
    const fixture = makeFixture();
    const result = await BY_NAME[name]!.run({ dataset: dataset ?? fixture.csv, out: path.join(fixture.folder, "x"), title: "t", png: false, ...request } as never);
    const html = fs.readFileSync(result.html_path as string, "utf8");
    const json = html.match(/var spec = (.*);\n\s*var runtime/)?.[1];
    expect(json).toBeDefined();
    return JSON.parse(json!);
  }

  test("scatter draws an OLS trendline per color group", async () => {
    const spec = await specOf("generate_scatter_plot", { x: "price", y: "units", color: "region", trendline: "ols" });
    const fits = spec.data.flatMap((d: any) => d.values ?? []).filter((v: any) => "_fit" in v);
    expect(new Set(fits.map((v: any) => v.region))).toEqual(new Set(["north", "south"]));
    expect(fits.length).toBe(200);
    expect(fits[0]._fit).toMatch(/^OLS: y = .*R² /);
  });

  test("scatter draws a LOWESS trendline", async () => {
    const spec = await specOf("generate_scatter_plot", { x: "price", y: "units", trendline: "lowess" });
    expect(JSON.stringify(spec)).toContain("LOWESS");
  });

  test("scatter refuses a trendline on a 3d plot", async () => {
    const fixture = makeFixture();
    await expect(BY_NAME.generate_scatter_plot!.run({ dataset: fixture.csv, out: path.join(fixture.folder, "x"), title: "t", png: false, x: "price", y: "units", z: "stock", trendline: "ols" } as never))
      .rejects.toThrow(/only supported for 2d/);
  });

  test("scatter with z renders a rotatable 3d Vega chart", async () => {
    const fixture = makeFixture();
    const result = await BY_NAME.generate_scatter_plot!.run({ dataset: fixture.csv, out: path.join(fixture.folder, "x"), title: "t", png: true, x: "price", y: "units", z: "stock", color: "region" } as never);
    const html = fs.readFileSync(result.html_path as string, "utf8");
    expect(html).toContain("schema/vega/v6");
    expect(html).toContain("mousedown");
    expect(htmlScriptsExternal(html)).toBe(false);
    expect(pngMagic(fs.readFileSync(result.image_path as string))).toBe(true);
  });

  test("bubble with z renders 3d bubbles sized by the size column", async () => {
    const fixture = makeFixture();
    const result = await BY_NAME.generate_bubble_plot!.run({ dataset: fixture.csv, out: path.join(fixture.folder, "x"), title: "t", png: true, x: "price", y: "units", z: "error", size: "stock" } as never);
    const html = fs.readFileSync(result.html_path as string, "utf8");
    expect(html).toContain("schema/vega/v6");
    expect(html).toContain('"name":"size"');
    expect(pngMagic(fs.readFileSync(result.image_path as string))).toBe(true);
  });

  test("distplot draws a KDE curve by default", async () => {
    const spec = await specOf("generate_distplot", { x: "price" });
    const curve = spec.data.flatMap((d: any) => d.values ?? []).filter((v: any) => "group" in v && "y" in v && !("count" in v));
    expect(curve.length).toBe(200);
    expect(curve.every((v: any) => v.y >= 0)).toBe(true);
  });

  test("pie pulls every slice out from the centre", async () => {
    const spec = await specOf("generate_pie_plot", { names: "group", values: "stock", pull: 0.2 });
    const slices = spec.data.flatMap((d: any) => d.values ?? []).filter((v: any) => "_cx" in v);
    expect(slices.length).toBeGreaterThan(0);
    for (const s of slices) expect(Math.hypot(s._cx - 300, s._cy - 260)).toBeCloseTo(30, 6);
  });

  test("pie refuses negative sizes and a hole past 0.95", async () => {
    const fixture = makeFixture();
    const tool = BY_NAME.generate_pie_plot!;
    await expect(tool.run({ dataset: fixture.csv, out: path.join(fixture.folder, "x"), title: "t", png: false, names: "group", values: "stock", hole: 0.99 } as never))
      .rejects.toThrow();
    fs.writeFileSync(path.join(fixture.folder, "neg.csv"), "k,v\na,3\nb,-1\n");
    await expect(tool.run({ dataset: path.join(fixture.folder, "neg.csv"), out: path.join(fixture.folder, "x"), title: "t", png: false, names: "k", values: "v" } as never))
      .rejects.toThrow(/negative/);
  });

  test("box draws notches, means and per-group outliers", async () => {
    const fixture = makeFixture();
    // group a has one high outlier; the same value is ordinary in group b
    const rows = ["g,v", ...[10, 11, 12, 11, 10, 12, 11, 40].map((v) => `a,${v}`), ...[30, 40, 50, 35, 45, 40, 38, 42].map((v) => `b,${v}`)];
    const csv = path.join(fixture.folder, "box.csv");
    fs.writeFileSync(csv, rows.join("\n") + "\n");
    const spec = await specOf("generate_box_plot", { x: "g", y: "v", notched: true, boxmean: true }, csv);
    const values = spec.data.flatMap((d: any) => d.values ?? []);
    const outliers = values.filter((v: any) => "_p" in v);
    expect(outliers.map((v: any) => [v.g, v.v])).toEqual([["a", 40]]);
    const means = values.filter((v: any) => "mean" in v);
    expect(means.find((v: any) => v._c < 0.5).mean).toBeCloseTo(14.625, 6);
    expect(JSON.stringify(spec)).toContain("strokeDash");
  });

  test("box splits each category by color", async () => {
    const spec = await specOf("generate_box_plot", { x: "month", y: "units", color: "region" });
    const boxes = spec.data.flatMap((d: any) => d.values ?? []).filter((v: any) => "median" in v);
    expect(boxes.length).toBe(6);
    expect(new Set(boxes.map((b: any) => b._legend))).toEqual(new Set(["north", "south"]));
  });
});
