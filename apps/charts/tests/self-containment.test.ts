import { test, expect } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { renderHtml } from "../src/render/html";

const spec = {
  width: 400,
  height: 300,
  data: { values: [{ x: 1, y: 2 }, { x: 2, y: 3 }] },
  mark: "line",
  encoding: {
    x: { field: "x", type: "quantitative" },
    y: { field: "y", type: "quantitative" },
  },
};

test("a CSV-fed chart renders offline HTML with no external references (spot check)", async () => {
  const { renderChart } = await import("../src/common");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "vulcanus-html-"));
  const csv = path.join(folder, "data.csv");
  fs.writeFileSync(csv, "price,units\n1,10\n2,18\n3,15\n");
  const out = path.join(folder, "chart");
  await renderChart(out, "t", false, {
    width: 400, height: 300,
    data: { values: [{ price: 1, units: 10 }, { price: 2, units: 18 }, { price: 3, units: 15 }] },
    mark: "circle",
    encoding: {
      x: { field: "price", type: "quantitative" },
      y: { field: "units", type: "quantitative" },
    },
  });
  const html = fs.readFileSync(`${out}.html`, "utf8");
  expect(html).not.toMatch(/(?:src|href)="https?:\/\//i);
});

test("HTML has no external resource references and inlines vega", () => {
  const html = renderHtml(spec);
  expect(html).not.toMatch(/(?:src|href)="https?:\/\//i);
  expect(html).not.toContain("<script src=");
  expect(html).not.toContain("<link ");
  expect(html).toContain("vega.parse");
});
