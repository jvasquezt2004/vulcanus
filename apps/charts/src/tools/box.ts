/** generate_box_plot: quartiles and outliers per category, optionally split by color. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset } from "../common";
import { COLORS, plottedRows, requireColumns, requireNumeric, resolveColor } from "../data";

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? sorted[lo]! : sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export const boxTool = makeTool(
  "generate_box_plot",
  "Generate a box plot from a CSV dataset, to compare the spread of groups: the median, quartiles and outliers of a numeric column, optionally one box per category (x) and split or colored by a second column (color). Supports horizontal boxes, notches, mean markers and showing all points.",
  {
    y: z.string().describe("Name of the numeric column whose distribution each box shows."),
    x: z.string().nullable().optional().describe("Name of a column that draws one box per value along the category axis. Optional: omit it for a single box."),
    color: z.string().nullable().optional().describe("Either the name of a column that colors (and, with x, splits) the boxes, or a CSS color applied to every box."),
    orientation: z.enum(["v", "h"]).default("v").describe("'v' for vertical boxes, 'h' for horizontal ones."),
    points: z.enum(["all", "outliers", "suspectedoutliers", "none"]).default("outliers").describe("Which individual observations to draw: 'all', 'outliers' (the default), 'suspectedoutliers' or 'none'."),
    notched: z.boolean().default(false).describe("Draw a notch around the median, which shows the confidence interval."),
    boxmean: z.boolean().default(false).describe("Mark the mean with a dashed line inside each box."),
    log: z.boolean().default(false).describe("Put the value axis on a logarithmic scale; the values must be positive."),
  },
  async (args) => {
    if (args.notched) throw new Error("notched box plots are not supported by the Bun port; use the Python charts fallback (apps/charts-mcp)");
    if (args.boxmean) throw new Error("boxmean is not supported by the Bun port; use the Python charts fallback (apps/charts-mcp)");
    const dataset = readDataset(args.dataset);
    requireColumns(dataset, args.x);
    requireNumeric(dataset, args.y, "summarize it with a box");
    if (args.log && dataset.rows.some((r) => typeof r[args.y] === "number" && (r[args.y] as number) <= 0)) {
      throw new Error(`Column '${args.y}' has non-positive values, which a log value axis cannot show`);
    }

    let [colorColumn, literalColor] = resolveColor(dataset, args.color);
    const sub = plottedRows(dataset.rows, args.y, args.x, colorColumn);

    const vertical = args.orientation === "v";
    const catAxis = args.x ?? colorColumn;
    const splitColor = args.x != null ? colorColumn : null;
    const boxColor = args.x == null ? colorColumn : null;

    // compute outlier flags per (category) group so we can layer points
    const groups = new Map<string, number[]>();
    for (const row of sub) {
      const key = catAxis == null ? "all" : String(row[catAxis]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row[args.y] as number);
    }
    const outlierFlags = new Map<number, boolean>();
    for (const [, values] of groups) {
      const sorted = [...values].sort((a, b) => a - b);
      const q1 = quantile(sorted, 0.25);
      const q3 = quantile(sorted, 0.75);
      const iqr = q3 - q1;
      const lower = q1 - 1.5 * iqr;
      const upper = q3 + 1.5 * iqr;
      for (const v of sorted) {
        outlierFlags.set(v, v < lower || v > upper);
      }
    }

    const rows = sub.map((row) => {
      const v = row[args.y] as number;
      return { ...row, _outlier: outlierFlags.get(v) ?? false };
    });

    const valueEncoding = {
      field: args.y,
      type: "quantitative" as const,
      scale: args.log ? { type: "log" as const, domain: [Math.min(...sub.map((r) => r[args.y] as number)), Math.max(...sub.map((r) => r[args.y] as number))] as never } : undefined,
      title: args.y,
    };
    const categoryEncoding =
      catAxis == null
        ? null
        : vertical
          ? { field: catAxis, type: "nominal" as const, title: catAxis, axis: { labelAngle: -30 } }
          : { field: catAxis, type: "nominal" as const, title: catAxis, axis: { grid: false } };

    const markConfig = vertical
      ? { type: "boxplot", orient: "vertical" }
      : { type: "boxplot", orient: "horizontal" };

    const boxLayer: Record<string, unknown> = {
      data: { values: rows },
      mark: markConfig,
      encoding: {
        ...(categoryEncoding ? (vertical ? { x: categoryEncoding } : { y: categoryEncoding }) : {}),
        ...(vertical ? { y: valueEncoding } : { x: valueEncoding }),
        ...(boxColor != null ? { color: { field: boxColor, type: "nominal", scale: { range: COLORS }, legend: { title: boxColor } } } : literalColor ? { color: { value: literalColor } } : {}),
      },
    };

    const layers = [boxLayer] as Array<Record<string, unknown>>;

    if (args.points !== "none" && splitColor == null && rows.length > 0) {
      const wanted = args.points === "all"
        ? rows
        : rows.filter((r) => r._outlier);
      if (wanted.length > 0) {
        layers.push({
          data: { values: wanted },
          mark: { type: "circle", size: 30, filled: true, filledOpacity: 0.8 },
          encoding: {
            ...(categoryEncoding ? (vertical ? { x: { field: catAxis! } } : { y: { field: catAxis! } }) : {}),
            ...(vertical ? { y: { field: args.y, type: "quantitative" } } : { x: { field: args.y, type: "quantitative" } }),
            color: literalColor ? { value: literalColor } : undefined,
          },
        });
      }
    }

    const spec: Record<string, unknown> = specSkeleton({ layer: layers });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);
