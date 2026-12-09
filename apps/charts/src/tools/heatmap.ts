/** generate_heatmap_plot: long-format x/y/z pivoted into a colored grid. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, colormapScale } from "../common";
import { plottedRows, requireColumns, requireNumeric } from "../data";
import { matrix } from "./grid";

export const heatmapTool = makeTool(
  "generate_heatmap_plot",
  "Generate a heatmap from a CSV dataset in long format, to compare a value across two categories by color: pass the x and y category columns and the numeric z column, and the (x, y) pairs are pivoted into a grid of colored cells. Use generate_imshow_plot instead when the data is already a matrix.",
  {
    x: z.string().describe("Name of the column for the horizontal axis; each value becomes a column of the grid."),
    y: z.string().describe("Name of the column for the vertical axis; each value becomes a row of the grid."),
    z: z.string().describe("Name of the numeric column with the value of each cell. Repeated (x, y) pairs are averaged."),
    colorscale: z.string().default("Viridis").describe("Colormap name, e.g. 'viridis', 'magma', 'Blues' or 'RdBu'."),
    text_auto: z.boolean().default(false).describe("Write each cell's value in the cell."),
  },
  async (args) => {
    const dataset = readDataset(args.dataset);
    requireColumns(dataset, args.x, args.y);
    requireNumeric(dataset, args.z, "color the cells");

    const sub = plottedRows(dataset.rows, args.x, args.y, args.z);
    const pivot = matrix(sub, args.x, args.y, args.z, false);
    const scale = colormapScale(args.colorscale);

    const rectLayer: Record<string, unknown> = {
      data: { values: pivot.rows },
      mark: { type: "rect", stroke: "white", strokeWidth: 0.5 },
      encoding: {
        x: { field: "x", type: "nominal", title: args.x, axis: { labelAngle: -30 } },
        y: { field: "y", type: "nominal", title: args.y, sort: "ascending" },
        color: { field: "value", type: "quantitative", scale: { scheme: scale }, legend: { title: args.z, format: "~s" } },
        tooltip: [
          { field: "x", type: "nominal", title: args.x },
          { field: "y", type: "nominal", title: args.y },
          { field: "value", type: "quantitative", title: args.z, format: "~s" },
        ],
      },
    };

    const layers = [rectLayer] as Array<Record<string, unknown>>;
    if (args.text_auto) {
      layers.push({
        data: { values: pivot.rows },
        mark: { type: "text", fontSize: 10, fill: "#1f2430" },
        encoding: {
          x: { field: "x", type: "nominal" },
          y: { field: "y", type: "nominal" },
          text: { field: "value", type: "quantitative", format: "~s" },
        },
      });
    }

    const spec: Record<string, unknown> = specSkeleton({ layer: layers });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);
