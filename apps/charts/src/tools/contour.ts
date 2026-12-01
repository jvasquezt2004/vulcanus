/** generate_contour_plot: 2d density grid (no z) or gridded z values, drawn as colored bands. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, colormapScale } from "../common";
import { plottedRows, requireColumns, requireNumeric } from "../data";
import { matrix, rectGrid } from "./grid";

export const contourTool = makeTool(
  "generate_contour_plot",
  "Generate a contour plot from a CSV dataset. With x, y and z columns the points are pivoted into a grid and z is drawn as filled bands or labeled lines; without z, the x/y points get a 2d density contour.",
  {
    x: z.string().describe("Name of the numeric column for the x axis."),
    y: z.string().describe("Name of the numeric column for the y axis."),
    z: z.string().nullable().optional().describe("Name of the numeric column with the value at each (x, y) point. Omit it to draw a density contour of the x/y points instead, which needs no z."),
    kind: z.enum(["filled", "lines"]).default("filled").describe("'filled' for colored contour bands, or 'lines' for contour lines with labels."),
    levels: z.number().default(10).describe("How many contour levels to draw."),
    colorscale: z.string().default("Viridis").describe("Colormap name, e.g. 'viridis', 'magma', 'Blues' or 'RdBu'."),
  },
  async (args) => {
    const dataset = readDataset(args.dataset);
    requireColumns(dataset, args.x, args.y, args.z);
    requireNumeric(dataset, args.x, "place it on a contour grid");
    requireNumeric(dataset, args.y, "place it on a contour grid");
    if (args.z != null) requireNumeric(dataset, args.z, "place it on a contour grid");
    const scale = colormapScale(args.colorscale);

    let cells: Array<Record<string, unknown>>;
    let xs: (string | number)[];
    let ys: (string | number)[];
    const label = args.z ?? "density";

    if (args.z == null) {
      const sub = plottedRows(dataset.rows, args.x, args.y);
      const grid = rectGrid(sub, args.x, args.y, null, 40, 32, "count");
      cells = grid.rows.map((row) => ({ x: row.x as number, y: row.y as number, value: row.value }));
      xs = cells.map((c) => c.x as number);
      ys = cells.map((c) => c.y as number);
    } else {
      const sub = plottedRows(dataset.rows, args.x, args.y, args.z);
      const pivot = matrix(sub, args.x, args.y, args.z, true);
      if (pivot.xs.length < 2 || pivot.ys.length < 2) {
        throw new Error("A contour needs at least two distinct values in both the x and y columns");
      }
      const xsNum = pivot.xs.map(Number);
      const ysNum = pivot.ys.map(Number);
      xs = xsNum; ys = ysNum;
      cells = pivot.rows.map((row) => ({ x: Number(row.x), y: Number(row.y), value: row.value as number }));
    }

    const firstLevels = args.kind === "lines" ? 6 : 10;
    const spec: Record<string, unknown> = specSkeleton({
      data: { values: cells },
      mark: { type: "rect", ...(args.kind === "lines" ? { stroke: "#1f2430", strokeWidth: 0.5 } : { stroke: "white", strokeWidth: 0.25 }) },
      encoding: {
        x: { field: "x", type: "quantitative", title: args.x, axis: { tickCount: firstLevels } },
        y: { field: "y", type: "quantitative", title: args.y, axis: { tickCount: firstLevels } },
        color: { field: "value", type: "quantitative", scale: { scheme: scale }, legend: { title: label, format: "~s" } },
        tooltip: [
          { field: "x", type: "quantitative", title: args.x, format: "~s" },
          { field: "y", type: "quantitative", title: args.y, format: "~s" },
          { field: "value", type: "quantitative", title: label, format: "~s" },
        ],
      },
    });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);

export { rectGrid as __rectGrid };
