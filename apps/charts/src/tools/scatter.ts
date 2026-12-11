/** generate_scatter_plot: x/y points with optional size/color, OLS or LOWESS trendlines, or a rotatable 3d view with z. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, tooltips } from "../common";
import { COLORS, colorGroups, isContinuous, plottedRows, requireColumns, requireNumeric, resolveColor } from "../data";
import { lowess, ols } from "../stats";
import { scatter3dSpec } from "./scatter3d";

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
    if (args.z != null && args.trendline != null) {
      throw new Error("trendline is only supported for 2d scatter plots; drop either z or trendline");
    }
    const [colorColumn, literalColor] = resolveColor(dataset, args.color);
    if (args.z != null) {
      requireNumeric(dataset, args.x, "place points on a 3d scatter plot");
      requireNumeric(dataset, args.y, "place points on a 3d scatter plot");
      requireNumeric(dataset, args.z, "place points on a 3d scatter plot");
      if (args.size != null) requireNumeric(dataset, args.size, "size the points");
      const rows = plottedRows(dataset.rows, args.x, args.y, args.z, args.size, colorColumn, args.hovername);
      const spec = scatter3dSpec(rows, { x: args.x, y: args.y, z: args.z, colorColumn, literalColor, size: args.size ?? null, sizeMax: args.size_max, hovername: args.hovername ?? null });
      return await renderChart(args.out, args.title, args.png, spec);
    }
    requireNumeric(dataset, args.x, "place points on a scatter plot");
    requireNumeric(dataset, args.y, "place points on a scatter plot");
    if (args.size != null) requireNumeric(dataset, args.size, "size the points");
    const sub = plottedRows(dataset.rows, args.x, args.y, args.size, colorColumn, args.hovername);

    const continuous = colorColumn != null && isContinuous(sub.map((r) => r[colorColumn]));
    const points: Record<string, unknown> = {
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
    };
    const layers = [points];
    if (args.trendline != null) {
      // One line per legend group, as the points are drawn; a color scale has no groups, so one line for all.
      const grouped = colorColumn != null && !continuous;
      const lines: Array<Record<string, unknown>> = [];
      for (const [group, frame] of colorGroups(sub, grouped ? colorColumn : null)) {
        if (frame.length < 3) continue;
        const xs = frame.map((r) => r[args.x] as number);
        const ys = frame.map((r) => r[args.y] as number);
        const tag = grouped ? { [colorColumn!]: frame[0]![colorColumn!] } : {};
        if (args.trendline === "ols") {
          const { slope, intercept } = ols(xs, ys);
          const meanY = ys.reduce((a, b) => a + b, 0) / ys.length;
          const total = ys.reduce((a, y) => a + (y - meanY) ** 2, 0);
          const residual = ys.reduce((a, y, i) => a + (y - (slope * xs[i]! + intercept)) ** 2, 0);
          const fit = `OLS: y = ${+slope.toPrecision(4)}·x ${intercept < 0 ? "−" : "+"} ${+Math.abs(intercept).toPrecision(4)} (R² ${total > 0 ? (1 - residual / total).toFixed(3) : "1.000"})`;
          const lo = Math.min(...xs);
          const hi = Math.max(...xs);
          for (let i = 0; i < 100; i++) {
            const x = lo + ((hi - lo) * i) / 99;
            lines.push({ ...tag, _tx: x, _ty: slope * x + intercept, _fit: fit, _line: String(group) });
          }
        } else {
          for (const [x, y] of lowess(xs, ys)) lines.push({ ...tag, _tx: x, _ty: y, _fit: "LOWESS", _line: String(group) });
        }
      }
      if (lines.length) {
        layers.push({
          data: { values: lines },
          mark: { type: "line", strokeWidth: 2, strokeDash: [6, 4], opacity: 0.95 },
          encoding: {
            x: { field: "_tx", type: "quantitative" },
            y: { field: "_ty", type: "quantitative" },
            detail: { field: "_line" },
            color: grouped
              ? { field: colorColumn!, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } }
              : { value: literalColor ?? "#333333" },
            tooltip: [{ field: "_fit", title: "trendline" }],
          },
        });
      }
    }
    const spec: Record<string, unknown> = specSkeleton(layers.length === 1 ? points : { layer: layers });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);
