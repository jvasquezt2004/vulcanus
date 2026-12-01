/** generate_bar_plot: group/stack/overlay/relative bars with histfunc aggregation. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, tooltips } from "../common";
import { COLORS, plottedRows, requireColumns, requireNumeric, resolveColor, compactNumber, pythonG, seriesColor } from "../data";

const AGG = { sum: "sum", avg: "mean", min: "min", max: "max" } as const;

export const barTool = makeTool(
  "generate_bar_plot",
  "Generate a bar chart from a CSV dataset: compare a value across categories or groups. Pick how colored series share a category with `barmode` (group, stack, overlay or relative), and flip the bars with `orientation` ('v' or 'h', inferred when omitted). Rows with the same category are combined with `histfunc` (sum by default).",
  {
    x: z.string().describe("Name of the column for the x axis: the category axis of vertical bars, or the value axis of horizontal ones."),
    y: z.string().describe("Name of the numeric column for the bar length (the y axis, unless the chart is horizontal)."),
    color: z.string().nullable().optional().describe("Either the name of a column that draws one bar per value within each category, or a CSS color (e.g. 'red', '#ff8800') applied to every bar."),
    barmode: z.enum(["group", "stack", "overlay", "relative"]).default("group").describe("How the colored series share a category: 'group' side by side, 'stack' on top of each other, 'overlay' drawn over each other, or 'relative' like stack but negative values go below zero."),
    orientation: z.enum(["v", "h"]).nullable().optional().describe("'v' for vertical bars, 'h' for horizontal ones. Omit to infer it from the column types (a numeric x with a text y gives horizontal bars)."),
    histfunc: z.enum(["sum", "avg", "min", "max"]).default("sum").describe("How rows that share a category (and color) are combined before drawing: 'sum', 'avg', 'min' or 'max'."),
    text_auto: z.boolean().default(false).describe("Write each bar's value on the bar."),
  },
  async (args) => {
    const dataset = readDataset(args.dataset);
    requireColumns(dataset, args.x, args.y, args.color);

    const categoricalX = !dataset.numeric.has(args.x);
    const categoricalY = !dataset.numeric.has(args.y);
    // the Python port infers orientation: numeric x + text y -> horizontal bars
    const orientation = args.orientation ?? (categoricalX || !categoricalY ? "v" : "h");
    const vertical = orientation === "v";
    const category = vertical ? args.x : args.y;
    const value = vertical ? args.y : args.x;
    requireNumeric(dataset, value, "set the bar length");

    const [colorColumn, literalColor] = resolveColor(dataset, args.color);
    if (colorColumn === category) {
      throw new Error(`color='${colorColumn}' repeats the category column; drop color, since the bars are already one per category`);
    }

    const sub = plottedRows(dataset.rows, category, value, colorColumn);
    const rows = aggregateBars(sub, category, value, colorColumn, args.histfunc);

    const barMark = {
      type: "bar",
      ...(args.barmode === "overlay" ? { opacity: 0.6 } : {}),
      ...(literalColor ? { fill: literalColor } : {}),
    };
    const stack = args.barmode === "stack" || args.barmode === "relative" ? "zero" : null;

    const categoryEncoding = vertical
      ? { field: category, type: "nominal", title: args.x, axis: { labelAngle: categoricalX ? -35 : 0 } }
      : { field: category, type: "nominal", title: args.y, axis: { grid: false } };
    const valueEncoding = vertical
      ? { field: value, type: "quantitative", title: args.y, axis: { format: "~s" }, ...(stack ? { stack } : {}) }
      : { field: value, type: "quantitative", title: args.x, axis: { format: "~s" }, ...(stack ? { stack } : {}) };

    const spec: Record<string, unknown> = specSkeleton({
      data: { values: rows },
      mark: barMark,
      encoding: {
        ...(vertical ? { x: categoryEncoding, y: valueEncoding } : { x: valueEncoding, y: categoryEncoding }),
        ...(colorColumn != null ? { color: { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } } : {}),
        tooltip: tooltips([category, value, colorColumn], { quantitative: [value] }),
      },
    });

    if (args.text_auto) {
      const barLayer: Record<string, unknown> = {
        data: { values: rows },
        mark: barMark,
        encoding: {
          x: vertical ? categoryEncoding : valueEncoding,
          y: vertical ? valueEncoding : categoryEncoding,
          ...(colorColumn != null ? { color: { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } } : {}),
          tooltip: tooltips([category, value, colorColumn], { quantitative: [value] }),
        },
      };
      spec.layer = [barLayer, {
        data: { values: rows },
        mark: { type: "text", fontSize: 11, fill: "#1f2430" },
        encoding: {
          x: vertical ? { field: category, type: "nominal" } : { field: value, type: "quantitative" },
          y: vertical ? { field: value, type: "quantitative" } : { field: category, type: "nominal" },
          text: { field: value, type: "quantitative", format: "~s" },
          color: colorColumn != null ? { field: colorColumn, type: "nominal" } : literalColor ? { value: literalColor } : undefined,
        },
      }] as never;
      delete spec.data;
      delete spec.mark;
      delete spec.encoding;
    }

    return await renderChart(args.out, args.title, args.png, spec);
  },
);

function aggregateBars(rows: Array<Record<string, unknown>>, category: string, value: string, colorColumn: string | null, histfunc: keyof typeof AGG) {
  const groups = new Map<string, { rows: Array<Record<string, unknown>>; category: string; color: string | null }>();
  for (const row of rows) {
    const cat = String(row[category]);
    const col = colorColumn == null ? null : String(row[colorColumn]);
    const key = `${cat}${col ?? ""}`;
    if (!groups.has(key)) groups.set(key, { rows: [], category: cat, color: col });
    groups.get(key)!.rows.push(row);
  }
  const out: Array<Record<string, unknown>> = [];
  for (const { rows: frame, category: cat, color } of groups.values()) {
    const values = frame.map((r) => r[value] as number).filter((v) => Number.isFinite(v));
    if (values.length === 0) continue;
    let agg: number;
    switch (histfunc) {
      case "sum": agg = values.reduce((a, b) => a + b, 0); break;
      case "avg": agg = values.reduce((a, b) => a + b, 0) / values.length; break;
      case "min": agg = Math.min(...values); break;
      case "max": agg = Math.max(...values); break;
    }
    const entry: Record<string, unknown> = { [category]: cat, [value]: agg };
    if (colorColumn != null) entry[colorColumn] = color;
    out.push(entry);
  }
  return out;
}
