/** generate_imshow_plot: a CSV that is already a matrix, drawn as one colored image. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, colormapScale } from "../common";

const MISSING = new Set(["", "NA", "N/A", "NaN", "null", "None", "NULL", "NaT"]);

export const imshowTool = makeTool(
  "generate_imshow_plot",
  "Render a CSV that is already a matrix (first column = row labels, remaining columns = numbers) as one colored image, like a correlation matrix or a small picture. Use generate_heatmap_plot instead when the data is in long x/y/z format.",
  {
    dataset: z.string().describe("Path to a CSV that is already a matrix: the first column holds the row labels and every other column is one numeric column of the matrix."),
    colorscale: z.string().default("Viridis").describe("Colormap name, e.g. 'viridis', 'magma', 'Blues' or 'RdBu'."),
    aspect: z.enum(["auto", "equal"]).default("auto").describe("'auto' stretches the cells to fill the plot; 'equal' keeps them square, which suits images."),
    text_auto: z.boolean().default(false).describe("Write each cell's value in the cell."),
  },
  async (args) => {
    const fs = await import("node:fs");
    if (!fs.existsSync(args.dataset)) throw new Error(`Dataset not found: ${args.dataset}`);
    const text = fs.readFileSync(args.dataset, "utf8");
    const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
    if (lines.length < 2) throw new Error("The CSV has no matrix columns after the row-label column");
    const header = lines[0]!.split(",").map((c) => c.trim());
    if (header.length < 2) throw new Error("The CSV has no matrix columns after the row-label column");
    const numericColumns = header.slice(1);
    const cells: Array<Record<string, unknown>> = [];
    const bad: string[] = [];
    for (const line of lines.slice(1)) {
      const parts = line.split(",");
      const label = (parts[0] ?? "").trim();
      for (let i = 1; i < parts.length; i++) {
        const raw = (parts[i] ?? "").trim();
        if (MISSING.has(raw)) continue;
        const value = Number(raw);
        if (!Number.isFinite(value)) {
          if (!bad.includes(numericColumns[i - 1]!)) bad.push(numericColumns[i - 1]!);
          continue;
        }
        cells.push({ row: label, column: numericColumns[i - 1], value });
      }
    }
    if (bad.length > 0) {
      throw new Error(`Column(s) ${bad.join(", ")} are not numeric; imshow needs a matrix with row labels in the first column and numbers in the rest`);
    }
    if (cells.length === 0) throw new Error("The CSV has no matrix columns after the row-label column");
    const scale = colormapScale(args.colorscale);

    const rectLayer: Record<string, unknown> = {
      data: { values: cells },
      mark: { type: "rect", stroke: "white", strokeWidth: 0.5 },
      encoding: {
        x: { field: "column", type: "nominal", title: "", axis: { labelAngle: -30 } },
        y: { field: "row", type: "nominal", title: "", sort: "ascending" },
        color: { field: "value", type: "quantitative", scale: { scheme: scale }, legend: { title: "", format: "~s" } },
        tooltip: [
          { field: "row", type: "nominal", title: "row" },
          { field: "column", type: "nominal", title: "column" },
          { field: "value", type: "quantitative", title: "value", format: "~s" },
        ],
      },
    };
    const layers = [rectLayer] as Array<Record<string, unknown>>;
    if (args.text_auto) {
      layers.push({
        data: { values: cells },
        mark: { type: "text", fontSize: 10, fill: "#1f2430" },
        encoding: {
          x: { field: "column", type: "nominal" },
          y: { field: "row", type: "nominal" },
          text: { field: "value", type: "quantitative", format: "~s" },
        },
      });
    }
    const spec: Record<string, unknown> = specSkeleton({ layer: layers });
    if (args.aspect === "equal") {
      spec.width = 600;
      spec.height = 520;
    }
    return await renderChart(args.out, args.title, args.png, spec);
  },
);
