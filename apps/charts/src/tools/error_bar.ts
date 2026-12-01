/** generate_error_bar_plot: scatter/line/bar with error bars (including asymmetric). */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, tooltips } from "../common";
import { COLORS, plottedRows, requireColumns, requireNumeric, resolveColor } from "../data";

export const errorBarTool = makeTool(
  "generate_error_bar_plot",
  "Generate a scatter, line or bar chart with error bars from a CSV dataset: measurements with their uncertainty, standard deviation or confidence interval. Pass the columns holding the errors as `error_x`/`error_y`, plus `error_x_minus`/`error_y_minus` for asymmetric bars. Rows become one point, line vertex or bar each.",
  {
    x: z.string().describe("Name of the column for the x axis (numeric or a category)."),
    y: z.string().describe("Name of the numeric column for the y axis, the value the error bars surround."),
    kind: z.enum(["scatter", "line", "bar"]).default("scatter").describe("'scatter' for independent points, 'line' to join the rows in file order, or 'bar' for one bar per row."),
    error_x: z.string().nullable().optional().describe("Numeric column with the x error (the plus side when it is asymmetric)."),
    error_x_minus: z.string().nullable().optional().describe("Numeric column with the x error on the minus side, making it asymmetric."),
    error_y: z.string().nullable().optional().describe("Numeric column with the y error (the plus side when it is asymmetric)."),
    error_y_minus: z.string().nullable().optional().describe("Numeric column with the y error on the minus side, making it asymmetric."),
    color: z.string().nullable().optional().describe("Either the name of a column that draws one series per value, or a CSS color applied to all of them."),
  },
  async (args) => {
    const dataset = readDataset(args.dataset);
    requireColumns(dataset, args.x);
    requireNumeric(dataset, args.y, "put error bars on it");

    for (const [plus, minus, axis] of [[args.error_x, args.error_x_minus, "x"], [args.error_y, args.error_y_minus, "y"]] as Array<[string | null | undefined, string | null | undefined, string]>) {
      if (minus != null && plus == null) {
        throw new Error(`error_${axis}_minus needs error_${axis} as well: pass the plus side too`);
      }
      for (const column of [plus, minus]) {
        if (column != null) {
          requireNumeric(dataset, column, "set the error bars");
          if (dataset.rows.some((row) => typeof row[column!] === "number" && (row[column!] as number) < 0)) {
            throw new Error(`Column '${column}' has negative errors; error bars take non-negative distances`);
          }
        }
      }
    }
    if (args.error_x == null && args.error_y == null) {
      throw new Error("Pass at least one of error_x or error_y; without errors use the scatter, line or bar tool");
    }
    if (args.kind === "bar" && args.error_x != null) {
      throw new Error("kind='bar' draws vertical bars, so their errors go in error_y; use kind='scatter' for error_x");
    }

    const [colorColumn, literalColor] = resolveColor(dataset, args.color);
    const sub = plottedRows(dataset.rows, args.x, args.y, args.error_x, args.error_x_minus, args.error_y, args.error_y_minus, colorColumn);
    const categoricalX = !dataset.numeric.has(args.x);

    const rows = sub.map((row) => {
      const errXPlus = args.error_x != null ? (row[args.error_x] as number) : null;
      const errXMinus = (args.error_x_minus != null ? (row[args.error_x_minus] as number) : errXPlus) ?? null;
      const errYPlus = args.error_y != null ? (row[args.error_y] as number) : null;
      const errYMinus = (args.error_y_minus != null ? (row[args.error_y_minus] as number) : errYPlus) ?? null;
      return {
        ...row,
        _x_low: errXPlus != null ? (row[args.x] as number) - (errXMinus ?? 0) : null,
        _x_high: errXPlus != null ? (row[args.x] as number) + errXPlus : null,
        _y_low: errYPlus != null ? (row[args.y] as number) - (errYMinus ?? 0) : null,
        _y_high: errYPlus != null ? (row[args.y] as number) + errYPlus : null,
      };
    });

    const colors = colorColumn != null ? undefined : literalColor ?? COLORS[0];

    const layers: Array<Record<string, unknown>> = [];

    // x-error rules (horizontal)
    if (args.error_x != null) {
      layers.push({
        data: { values: rows },
        mark: { type: "rule", thickness: 1.5 },
        encoding: {
          x: { field: "_x_low", type: "quantitative" },
          x2: { field: "_x_high", type: "quantitative" },
          y: { field: "y", type: "quantitative" },
          color: colors != null ? (colorColumn != null ? { field: colorColumn, type: "nominal" } : { value: colors }) : undefined,
        },
      } as Record<string, unknown>);
    }

    // y-error rules (vertical)
    if (args.error_y != null) {
      layers.push({
        data: { values: rows },
        mark: { type: "rule", thickness: 1.5 },
        encoding: {
          y: { field: "_y_low", type: "quantitative" },
          y2: { field: "_y_high", type: "quantitative" },
          x: categoricalX ? { field: "x", type: "nominal" } : { field: "x", type: "quantitative" },
          color: colors != null ? (colorColumn != null ? { field: colorColumn, type: "nominal" } : { value: colors }) : undefined,
        },
      } as Record<string, unknown>);
    }

    // the marks themselves
    if (args.kind === "scatter") {
      layers.push({
        data: { values: rows },
        mark: { type: "circle", size: 100, filled: true, opacity: 0.8 },
        encoding: {
          x: { field: "x", type: categoricalX ? "nominal" : "quantitative", title: "x" },
          y: { field: "y", type: "quantitative", title: "y" },
          ...(colorColumn != null
            ? { color: { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
            : literalColor
              ? { color: { value: literalColor } }
              : {}),
          tooltip: tooltips([args.x, args.y, colorColumn], { quantitative: [args.y] }),
        },
      });
    } else if (args.kind === "line") {
      layers.push({
        data: { values: rows },
        mark: { type: "line", strokeWidth: 2 },
        encoding: {
          x: { field: "x", type: categoricalX ? "nominal" : "quantitative", title: "x" },
          y: { field: "y", type: "quantitative", title: "y" },
          color: colorColumn != null ? { field: colorColumn, type: "nominal" } : literalColor ? { value: literalColor } : undefined,
        },
      });
      layers.push({
        data: { values: rows },
        mark: { type: "circle", size: 50, filled: true },
        encoding: {
          x: { field: "x", type: categoricalX ? "nominal" : "quantitative" },
          y: { field: "y", type: "quantitative" },
          color: colorColumn != null ? { field: colorColumn, type: "nominal" } : literalColor ? { value: literalColor } : undefined,
        },
      });
    } else {
      layers.push({
        data: { values: rows },
        mark: { type: "bar" },
        encoding: {
          x: { field: "x", type: categoricalX ? "nominal" : "quantitative", title: "x", axis: { grid: false } },
          y: { field: "y", type: "quantitative", title: "y" },
          color: colorColumn != null ? { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } : literalColor ? { value: literalColor } : undefined,
          tooltip: tooltips([args.x, args.y, colorColumn], { quantitative: [args.y] }),
        },
      });
    }

    const spec: Record<string, unknown> = specSkeleton({ layer: layers });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);
