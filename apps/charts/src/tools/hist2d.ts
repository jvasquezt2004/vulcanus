/** generate_2d_histogram_plot: 2D grid of bins, colored by count or an aggregated z column. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, colormapScale } from "../common";
import { plottedRows, requireColumns, requireNumeric } from "../data";
import { rectGrid } from "./grid";

export const hist2dTool = makeTool(
  "generate_2d_histogram_plot",
  "Generate a 2d histogram from a CSV dataset, to see where many overlapping points concentrate: the x/y plane is split into a grid of bins and each cell is colored by how many rows fall in it, or by an aggregation of the z column (histfunc sum, avg, min or max).",
  {
    x: z.string().describe("Name of the numeric column for the horizontal axis."),
    y: z.string().describe("Name of the numeric column for the vertical axis."),
    z: z.string().nullable().optional().describe("Numeric column aggregated inside each (x, y) cell when histfunc is not 'count'. Optional and unused for counting rows."),
    histfunc: z.enum(["count", "sum", "avg", "min", "max"]).default("count").describe("How rows in a cell are combined: 'count' counts them, while 'sum', 'avg', 'min' and 'max' aggregate the z column."),
    histnorm: z.enum(["count", "percent", "probability", "density", "probability density"]).default("count").describe("What the cell colors mean: 'count', 'percent', 'probability', 'density' or 'probability density'."),
    nbinsx: z.number().default(10).describe("How many bins along the x axis."),
    nbinsy: z.number().default(10).describe("How many bins along the y axis."),
    colorscale: z.string().default("Viridis").describe("Colormap name, e.g. 'viridis', 'magma', 'Blues' or 'RdBu'."),
    text_auto: z.boolean().default(false).describe("Write each cell's value in the cell."),
  },
  async (args) => {
    requireColumns(readDataset(args.dataset), args.x, args.y);
    const dataset = readDataset(args.dataset);
    requireNumeric(dataset, args.x, "bin it");
    requireNumeric(dataset, args.y, "bin it");
    if (args.histfunc === "count" && args.z != null) {
      throw new Error("z is only used when histfunc is sum, avg, min or max; drop it to count rows");
    }
    if (args.histfunc !== "count") {
      if (args.z == null) throw new Error(`histfunc='${args.histfunc}' aggregates the z column, so pass z as well`);
      requireNumeric(dataset, args.z, "aggregate it");
      if (args.histnorm !== "count") throw new Error("histnorm only applies when histfunc='count'; keep the heights as counts for an aggregation");
    }
    if (args.histnorm !== "count" && args.histfunc !== "count") {
      throw new Error("histnorm only applies when histfunc='count'; keep the heights as counts for an aggregation");
    }

    const sub = plottedRows(dataset.rows, args.x, args.y, args.z);
    const grid = rectGrid(sub, args.x, args.y, args.z ?? null, args.nbinsx, args.nbinsy, args.histfunc);
    const label = args.histfunc === "count" ? args.histnorm : `${args.histfunc}(${args.z})`;
    const scale = colormapScale(args.colorscale);

    const rectLayer: Record<string, unknown> = {
      data: { values: grid.rows },
      mark: { type: "rect", stroke: "white", strokeWidth: 0.5 },
      encoding: {
        x: { field: "x", type: "quantitative", title: args.x, bin: { maxbins: args.nbinsx } },
        y: { field: "y", type: "quantitative", title: args.y, bin: { maxbins: args.nbinsy } },
        color: { field: "value", type: "quantitative", scale: { scheme: scale }, legend: { title: label, format: "~s" } },
        tooltip: [
          { field: "x", type: "quantitative", title: args.x, format: "~s" },
          { field: "y", type: "quantitative", title: args.y, format: "~s" },
          { field: "value", type: "quantitative", title: label, format: "~s" },
        ],
      },
    };
    const layers = [rectLayer] as Array<Record<string, unknown>>;
    if (args.text_auto) {
      layers.push({
        data: { values: grid.rows },
        mark: { type: "text", fontSize: 10, fill: "#1f2430" },
        encoding: {
          x: { field: "x", type: "quantitative", bin: { maxbins: args.nbinsx } },
          y: { field: "y", type: "quantitative", bin: { maxbins: args.nbinsy } },
          text: { field: "value", type: "quantitative", format: "~s" },
        },
      });
    }
    const spec: Record<string, unknown> = specSkeleton({ layer: layers });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);
