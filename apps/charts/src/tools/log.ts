/** generate_log_plot: line/scatter on log axes. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, tooltips } from "../common";
import { COLORS, plottedRows, requireColumns, requireNumeric, resolveColor } from "../data";

export const logTool = makeTool(
  "generate_log_plot",
  "Generate a line or scatter chart on logarithmic axes from a CSV dataset, for exponential growth, power laws and values spanning orders of magnitude. Both axes are log by default; set log_x or log_y to false for a semilog plot. The values on a log axis must be positive.",
  {
    x: z.string().describe("Name of the numeric column for the x axis. A log x axis needs positive values."),
    y: z.string().describe("Name of the numeric column for the y axis. A log y axis needs positive values."),
    kind: z.enum(["line", "scatter"]).default("line").describe("'line' joins the rows in file order; 'scatter' draws independent points."),
    log_x: z.boolean().default(true).describe("Put the x axis on a logarithmic scale."),
    log_y: z.boolean().default(true).describe("Put the y axis on a logarithmic scale. Turn one off for a semilog plot."),
    color: z.string().nullable().optional().describe("Either the name of a column that draws one line (or point group) per value, or a CSS color applied to all."),
    markers: z.boolean().default(false).describe("With kind='line', also draw a dot at every data point."),
    hovername: z.string().nullable().optional().describe("Name of the column whose value appears at the top of every tooltip box. Optional, only used in the HTML output."),
  },
  async (args) => {
    if (!args.log_x && !args.log_y) {
      throw new Error("Both axes are linear; use generate_line_plot or generate_scatter_plot instead of a log plot");
    }
    const dataset = readDataset(args.dataset);
    requireColumns(dataset, args.x, args.y, args.hovername);
    const [colorColumn, literalColor] = resolveColor(dataset, args.color);
    requireNumeric(dataset, args.x, "use a log axis");
    requireNumeric(dataset, args.y, "use a log axis");
    const sub = plottedRows(dataset.rows, args.x, args.y, colorColumn);
    const xVals = sub.map((r) => r[args.x] as number);
    const yVals = sub.map((r) => r[args.y] as number);
    if (args.log_x && xVals.some((v) => v <= 0)) throw new Error(`Column '${args.x}' has non-positive values, which a log x axis cannot show`);
    if (args.log_y && yVals.some((v) => v <= 0)) throw new Error(`Column '${args.y}' has non-positive values, which a log y axis cannot show`);

    const skeleton = specSkeleton({
      data: { values: sub },
      encoding: {
        x: { field: args.x, type: "quantitative", scale: { type: args.log_x ? "log" : "linear" }, title: args.x },
        y: { field: args.y, type: "quantitative", scale: { type: args.log_y ? "log" : "linear" }, title: args.y },
        ...(colorColumn != null
          ? { color: { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
          : literalColor
            ? { color: { value: literalColor } }
            : {}),
        tooltip: tooltips([args.x, args.y, colorColumn, args.hovername], { quantitative: [args.x, args.y] }),
      },
    });

    const spec: Record<string, unknown> = args.kind === "scatter"
      ? {
          ...skeleton,
          mark: { type: "circle", opacity: 0.75, stroke: "white", strokeWidth: 0.4, size: 100 },
        }
      : args.markers
        ? {
            ...skeleton,
            layer: [
              {
                ...skeleton,
                mark: { type: "line", strokeWidth: 2, stroke: literalColor ?? undefined },
              },
              {
                data: { values: sub },
                mark: { type: "circle", size: 60, filled: true, stroke: "white", strokeWidth: 0.4 },
                encoding: {
                  x: { field: args.x, type: "quantitative" },
                  y: { field: args.y, type: "quantitative" },
                  color: colorColumn != null
                    ? { field: colorColumn, type: "nominal" }
                    : literalColor
                      ? { value: literalColor }
                      : { value: COLORS[0] },
                },
              },
            ],
          }
        : {
            ...skeleton,
            mark: { type: "line", strokeWidth: 2, stroke: literalColor ?? undefined },
          };
    return await renderChart(args.out, args.title, args.png, spec);
  },
);
