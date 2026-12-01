/** generate_scatter_plot: x/y points with optional size/color. 3D and trendlines rejected. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, tooltips } from "../common";
import { COLORS, isContinuous, plottedRows, requireColumns, requireNumeric, resolveColor } from "../data";

export const scatterTool = makeTool(
  "generate_scatter_plot",
  "Generate a scatter plot from a CSV dataset: the relationship or correlation between two numeric columns, with its clusters and outliers. If the data is not a CSV yet, save it to one first (e.g. with pandas), then pass its path. Add the z axis column to get a 3d plot.",
  {
    x: z.string().describe("Name of the column to use for the x axis."),
    y: z.string().describe("Name of the column to use for the y axis."),
    z: z.string().nullable().optional().describe("Name of the column to use for the z axis. Add it to render a 3d scatter plot."),
    color: z.string().nullable().optional().describe("Either the name of a column to color points by, or a CSS color (e.g. 'red', '#ff8800') applied to every point."),
    size: z.string().nullable().optional().describe("Name of the numeric column that sets the area of each point. Only add it if the column exists in the data. For a chart whose main point is the bubble size, use generate_bubble_plot."),
    size_max: z.number().default(20).describe("Only used with size: width, in pixels, of the largest point."),
    hovername: z.string().nullable().optional().describe("Name of the column whose value appears at the top of every tooltip box when hovering. Optional, only used in the HTML output."),
    trendline: z.enum(["ols", "lowess"]).nullable().optional().describe("Statistical best fit line, only for 2d plots: 'ols' for a linear fit or 'lowess' for a smooth local one."),
  },
  async (args) => {
    const dataset = readDataset(args.dataset);
    requireColumns(dataset, args.x, args.y, args.z, args.size, args.hovername);
    if (args.z != null) {
      throw new Error("A 3d scatter is not supported by the Bun port (it needs the z axis); use the Python charts fallback (apps/charts-mcp) for 3d");
    }
    if (args.trendline != null) {
      throw new Error(`trendline='${args.trendline}' is not supported by the Bun port; use the Python charts fallback (apps/charts-mcp)`);
    }
    const [colorColumn, literalColor] = resolveColor(dataset, args.color);
    requireNumeric(dataset, args.x, "place points on a scatter plot");
    requireNumeric(dataset, args.y, "place points on a scatter plot");
    if (args.size != null) requireNumeric(dataset, args.size, "size the points");
    const sub = plottedRows(dataset.rows, args.x, args.y, args.size, colorColumn, args.hovername);

    const continuous = colorColumn != null && isContinuous(sub.map((r) => r[colorColumn]));
    const spec: Record<string, unknown> = specSkeleton({
      data: { values: sub },
      mark: { type: "circle", filled: true, opacity: 0.75, stroke: "white", strokeWidth: 0.4 },
      encoding: {
        x: { field: args.x, type: "quantitative", title: args.x },
        y: { field: args.y, type: "quantitative", title: args.y },
        ...(args.size != null ? { size: { field: args.size, type: "quantitative", title: args.size, scale: { range: [1, Math.min(400, args.size_max * args.size_max)] } } } : {}),
        ...(colorColumn != null && continuous
          ? { color: { field: colorColumn, type: "quantitative", scale: { scheme: "viridis" }, legend: { title: colorColumn } } }
          : colorColumn != null
            ? { color: { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
            : literalColor
              ? { color: { value: literalColor } }
              : {}),
        tooltip: tooltips([
          args.x, args.y, args.size, colorColumn, args.hovername,
        ], { quantitative: [args.x, args.y, args.size ?? ""].filter((s) => s !== "") }),
      },
    });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);
