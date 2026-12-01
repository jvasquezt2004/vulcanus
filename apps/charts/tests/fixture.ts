/** A tiny shared CSV fixture (deterministic) and paths the tools read. */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

export interface Fixture {
  folder: string;
  csv: string;
  matrix: string;
}

export function makeFixture(prefix = "vulcanus-charts-"): Fixture {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  // 30 rows, three categories, varied values
  const lines = ["month,region,price,units,stock,error,shade,group"];
  for (let i = 0; i < 30; i++) {
    const month = ["jan", "feb", "mar"][i % 3];
    const region = ["north", "south"][i % 2];
    const price = 5 + ((i * 7) % 40);
    const units = 20 + Math.sin(i) * 5;
    const stock = 2 + ((i * 13) % 8);
    const error = 0.1 + (i % 4) * 0.25;
    const shade = (i % 10) / 10;
    const group = ["a", "b", "c"][i % 3];
    lines.push(`${month},${region},${price},${units.toFixed(3)},${stock},${error.toFixed(2)},${shade.toFixed(2)},${group}`);
  }
  const csv = path.join(folder, "data.csv");
  fs.writeFileSync(csv, lines.join("\n") + "\n");
  const matrix = path.join(folder, "matrix.csv");
  fs.writeFileSync(matrix, [
    "row,a,b,c",
    "alpha,2.1,3.4,1.2",
    "beta,-1.2,0.9,2.3",
    "gamma,0.5,-2.1,1.7",
  ].join("\n") + "\n");
  return { folder, csv, matrix };
}

export function pngMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}

export function htmlScriptsExternal(html: string): boolean {
  // forbidden: any external script/style/image reference (script bodies are inline and self-contained)
  return /<script[^>]+src=/i.test(html) || /<link[^>]+href=/i.test(html) || /<img[^>]+src=/i.test(html);
}

export const TOOL_REQUESTS = {
  generate_scatter_plot: { x: "price", y: "units", color: "region" },
  generate_bubble_plot: { x: "price", y: "units", size: "stock", color: "region" },
  generate_line_plot: { x: "month", y: "units", color: "region", kind: "line" },
  generate_bar_plot: { x: "month", y: "units", histfunc: "sum" },
  generate_pie_plot: { names: "region", values: "stock" },
  generate_contour_plot: { x: "price", y: "units" },
  generate_heatmap_plot: { x: "month", y: "region", z: "units" },
  generate_imshow_plot: {},
  generate_ternary_plot: { a: "price", b: "units", c: "stock", color: "region" },
  generate_log_plot: { x: "price", y: "stock", kind: "scatter" },
  generate_error_bar_plot: { x: "price", y: "units", error_y: "error" },
  generate_box_plot: { y: "units", x: "region" },
  generate_histogram_plot: { x: "price" },
  generate_distplot: { x: "price", curve: "normal" },
  generate_2d_histogram_plot: { x: "price", y: "units", nbinsx: 8, nbinsy: 8 },
} as const;

export const TOOL_NAMES = Object.keys(TOOL_REQUESTS) as Array<keyof typeof TOOL_REQUESTS>;
