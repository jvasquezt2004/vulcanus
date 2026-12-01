/** generate_ternary_plot: three-part composition mapped to a triangle via barycentric projection. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, tooltips } from "../common";
import { COLORS, plottedRows, requireColumns, requireNumeric, resolveColor, seriesColor } from "../data";
import { colorGroups } from "../data";

const HEIGHT = Math.sqrt(3) / 2;
const GRID = [0.2, 0.4, 0.6, 0.8];

export const ternaryTool = makeTool(
  "generate_ternary_plot",
  "Generate a ternary plot from three numeric columns that are parts of a whole (a, b and c, the fractions are normalized by their sum). Points go at the top (a), bottom-left (b) and bottom-right (c) corners. Supports scatter or line, color and point size.",
  {
    a: z.string().describe("Name of the numeric column for the top component."),
    b: z.string().describe("Name of the numeric column for the bottom-left component."),
    c: z.string().describe("Name of the numeric column for the bottom-right component."),
    kind: z.enum(["scatter", "line"]).default("scatter").describe("'scatter' for points, or 'line' to join the rows in file order."),
    color: z.string().nullable().optional().describe("Either the name of a column to color by (a category, or a numeric scale that gets a colorbar), or a CSS color applied to every point."),
    size: z.string().nullable().optional().describe("Name of a numeric column that sets each point's area, for kind='scatter'. Optional."),
    size_max: z.number().default(20).describe("Only used with size: width, in pixels, of the largest point."),
    markers: z.boolean().default(false).describe("With kind='line', also draw a dot at every row."),
    hovername: z.string().nullable().optional().describe("Name of the column whose value appears at the top of every tooltip box. Optional, only used in the HTML output."),
  },
  async (args) => {
    const dataset = readDataset(args.dataset);
    requireColumns(dataset, args.hovername);
    for (const column of [args.a, args.b, args.c]) requireNumeric(dataset, column, "place it on a ternary axis");
    const parts = dataset.rows.filter((r) => r[args.a] != null || r[args.b] != null || r[args.c] != null);
    if (parts.some((r) => (r[args.a] as number) < 0 || (r[args.b] as number) < 0 || (r[args.c] as number) < 0)) {
      throw new Error(`Columns '${args.a}', '${args.b}' and '${args.c}' must be non-negative`);
    }
    if (parts.some((r) => (r[args.a] as number) + (r[args.b] as number) + (r[args.c] as number) <= 0)) {
      throw new Error(`Some rows have '${args.a}' + '${args.b}' + '${args.c}' = 0, so they have no position on the triangle`);
    }
    if (args.size != null) {
      requireNumeric(dataset, args.size, "size the points");
      if (args.kind !== "scatter") throw new Error("size only applies to kind='scatter'; use markers or a color column for a line chart");
    }

    const [colorColumn, literalColor] = resolveColor(dataset, args.color);
    const sub = plottedRows(dataset.rows, args.a, args.b, args.c, args.size, colorColumn, args.hovername);

    const points = sub.map((row) => {
      const a = row[args.a] as number;
      const b = row[args.b] as number;
      const c = row[args.c] as number;
      const total = a + b + c;
      return {
        ...row,
        _x: (0.5 * a + c) / total,
        _y: (HEIGHT * a) / total,
      };
    });

    const triangleLines = [{ kind: "triangle", x1: 0, y1: 0, x2: 1, y2: 0 }, { kind: "triangle", x1: 1, y1: 0, x2: 0.5, y2: HEIGHT }, { kind: "triangle", x1: 0.5, y1: HEIGHT, x2: 0, y2: 0 }];
    for (const f of GRID) {
      // a = f: horizontal at height*f
      triangleLines.push({ kind: "grid", x1: 0.5 * f, y1: HEIGHT * f, x2: 1 - 0.5 * f, y2: HEIGHT * f });
      // b = f: from bottom edge to left side
      triangleLines.push({ kind: "grid", x1: 1 - f, y1: 0, x2: 0.5 * (1 - f), y2: HEIGHT * (1 - f) });
      // c = f: from bottom edge to right side
      triangleLines.push({ kind: "grid", x1: f, y1: 0, x2: 0.5 + 0.5 * f, y2: HEIGHT * (1 - f) });
    }

    const layers: Array<Record<string, unknown>> = [
      {
        data: { values: triangleLines },
        mark: { type: "rule", stroke: "#999999", strokeWidth: 0.6, opacity: 0.5 },
        encoding: {
          x: { field: "x1", type: "quantitative" },
          x2: { field: "x2", type: "quantitative" },
          y: { field: "y1", type: "quantitative" },
          y2: { field: "y2", type: "quantitative" },
        },
      },
      {
        data: { values: [{ kind: "triangleOutline", x1: 0, y1: 0, x2: 1, y2: 0 }, { kind: "triangleOutline", x1: 1, y1: 0, x2: 0.5, y2: HEIGHT }, { kind: "triangleOutline", x1: 0.5, y1: HEIGHT, x2: 0, y2: 0 }] },
        mark: { type: "rule", stroke: "#444444", strokeWidth: 1.4 },
        encoding: {
          x: { field: "x1", type: "quantitative" },
          x2: { field: "x2", type: "quantitative" },
          y: { field: "y1", type: "quantitative" },
          y2: { field: "y2", type: "quantitative" },
        },
      },
    ];

    // corner labels
    for (const [kind, x, y, label] of [
      ["a", 0.5, HEIGHT + 0.05, args.a],
      ["b", -0.03, -0.05, args.b],
      ["c", 1.03, -0.05, args.c],
    ] as Array<[string, number, number, string]>) {
      layers.push({
        data: { values: [{ x, y, _label: label }] },
        mark: { type: "text", fontSize: 14, fontWeight: "bold", fill: "#1f2430", align: kind === "b" ? "end" : kind === "c" ? "start" : "center" },
        encoding: {
          x: { field: "x", type: "quantitative" },
          y: { field: "y", type: "quantitative" },
          text: { value: label },
        },
      } as Record<string, unknown>);
    }

    // data marks
    const colorIsContinuous = colorColumn != null && isContinuousColor(sub, colorColumn);
    if (args.kind === "scatter") {
      layers.push({
        data: { values: points },
        mark: { type: "circle", filled: true, opacity: 0.8, stroke: "white", strokeWidth: 0.4 },
        encoding: {
          x: { field: "_x", type: "quantitative" },
          y: { field: "_y", type: "quantitative" },
          ...(args.size != null ? { size: { field: args.size, type: "quantitative", scale: { range: [20, Math.min(400, args.size_max * args.size_max)] } } } : {}),
          ...(colorColumn != null && colorIsContinuous
            ? { color: { field: colorColumn, type: "quantitative", scale: { scheme: "viridis" }, legend: { title: colorColumn } } }
            : colorColumn != null
              ? { color: { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
              : literalColor
                ? { color: { value: literalColor } }
                : {}),
          tooltip: tooltips([args.a, args.b, args.c, colorColumn, args.hovername], { quantitative: [args.a, args.b, args.c] }),
        },
      });
    } else {
      layers.push({
        data: { values: points },
        mark: { type: "line", strokeWidth: 1.8 },
        encoding: {
          x: { field: "_x", type: "quantitative", axis: { grid: false } },
          y: { field: "_y", type: "quantitative", axis: { grid: false } },
          ...(colorColumn != null && colorIsContinuous
            ? { color: { field: colorColumn, type: "quantitative", scale: { scheme: "viridis" }, legend: { title: colorColumn } } }
            : colorColumn != null
              ? { color: { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
              : literalColor
                ? { color: { value: literalColor } }
                : {}),
          tooltip: tooltips([args.a, args.b, args.c, colorColumn, args.hovername], { quantitative: [args.a, args.b, args.c] }),
        },
      });
      if (args.markers) {
        layers.push({
          data: { values: points },
          mark: { type: "circle", size: 60, filled: true, stroke: "white", strokeWidth: 0.4 },
          encoding: {
            x: { field: "_x", type: "quantitative" },
            y: { field: "_y", type: "quantitative" },
            color: colorColumn != null
              ? { field: colorColumn, type: colorIsContinuous ? "quantitative" : "nominal" }
              : literalColor
                ? { value: literalColor }
                : undefined,
          },
        });
      }
    }

    const spec: Record<string, unknown> = specSkeleton({
      layer: layers,
      width: 700,
      height: 620,
      config: { axis: { format: null, ticks: false, domain: false }, legend: { title: null } },
    });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);

function isContinuousColor(rows: Array<Record<string, unknown>>, column: string) {
  const values = rows.map((r) => r[column]);
  if (!values.every((v) => typeof v === "number")) return false;
  return new Set(values).size > 20;
}
