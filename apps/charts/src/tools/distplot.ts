/** generate_distplot: histogram + smooth normal/KDE curve + optional rug. KDE rejected (normal curve supported). */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, tooltips } from "../common";
import { COLORS, plottedRows, requireNumeric, resolveColor, seriesColor } from "../data";
import { binEdges, binIndex } from "./grid";
import { colorGroups } from "../data";

const HEIGHT_FACTORS: Record<string, (count: number, width: number) => number> = {
  count: () => 1,
  percent: (count) => 100.0 / count,
  probability: (count) => 1.0 / count,
  density: (_count, width) => 1.0 / width,
  "probability density": (count, width) => 1.0 / (count * width),
};

const CURVE_FACTORS: Record<string, (count: number, width: number) => number> = {
  count: (count, width) => count * width,
  percent: (_count, width) => 100.0 * width,
  probability: (_count, width) => width,
  density: (count) => count,
  "probability density": () => 1.0,
};

export const distplotTool = makeTool(
  "generate_distplot",
  "Generate a distribution plot from a CSV dataset: a histogram of one numeric column with a smooth density curve over it and an optional rug of the individual observations. Use `color` to compare groups.",
  {
    x: z.string().describe("Name of the numeric column whose distribution is shown."),
    color: z.string().nullable().optional().describe("Either the name of a column that draws one histogram and curve per value, or a CSS color applied to the single series."),
    bins: z.number().default(20).describe("How many histogram bins to split the values into."),
    histnorm: z.enum(["count", "percent", "probability", "density", "probability density"]).default("probability density").describe("What the bar heights mean: 'count', 'percent', 'probability', 'density' or 'probability density'. The curve is scaled to sit on the bars."),
    curve: z.enum(["kde", "normal", "none"]).default("kde").describe("The smooth curve drawn over the bars: 'kde' (a kernel density estimate from the data), 'normal' (a normal curve with the data's mean and standard deviation) or 'none'."),
    rug: z.boolean().default(false).describe("Draw a small tick at the baseline for every observation."),
  },
  async (args) => {
    if (args.curve === "kde") {
      throw new Error("curve='kde' is not supported by the Bun port; use curve='normal' or curve='none', or the Python charts fallback (apps/charts-mcp) for kde");
    }
    const dataset = readDataset(args.dataset);
    requireNumeric(dataset, args.x, "show its distribution");
    const [colorColumn, literalColor] = resolveColor(dataset, args.color);

    const sub = plottedRows(dataset.rows, args.x, colorColumn);
    const xVals = sub.map((r) => r[args.x] as number);
    const edges = binEdges(Math.min(...xVals), Math.max(...xVals), args.bins);
    const width = edges[1]! - edges[0]!;

    const barRows: Array<Record<string, unknown>> = [];
    const curveRows: Array<Record<string, unknown>> = [];
    const groups = colorGroups(sub, colorColumn);
    for (const [i, [label, frame]] of groups.entries()) {
      const values = frame.map((r) => r[args.x] as number);
      const color = seriesColor(i, literalColor);
      const counts = new Array(args.bins).fill(0) as number[];
      for (const v of values) {
        const idx = binIndex(v, edges);
        if (idx >= 0) counts[idx]! += 1;
      }
      const factor = HEIGHT_FACTORS[args.histnorm]!(frame.length, width);
      for (let k = 0; k < args.bins; k++) {
        barRows.push({ x0: edges[k]!, x1: edges[k + 1]!, height: counts[k]! * factor, group: label, _color: color });
      }

      // normal curve overlay
      if (args.curve !== "none" && values.length >= 2 && (Math.max(...values) - Math.min(...values)) > 0) {
        const mean = values.reduce((a, b) => a + b, 0) / values.length;
        const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
        const std = Math.sqrt(variance);
        const padding = 0.05 * (Math.max(...values) - Math.min(...values));
        const grid = 200;
        const curveFactor = CURVE_FACTORS[args.histnorm]!(values.length, width);
        for (let j = 0; j < grid; j++) {
          const x = Math.min(...values) - padding + (j / (grid - 1)) * (Math.max(...values) + padding - (Math.min(...values) - padding));
          const z = (x - mean) / std;
          const pdf = Math.exp(-0.5 * z * z) / (std * Math.sqrt(2 * Math.PI));
          curveRows.push({ x, y: pdf * curveFactor, group: label, _color: color });
        }
      }
    }

    const label = args.histnorm;

    const barLayer: Record<string, unknown> = {
      data: { values: barRows },
      mark: { type: "rect", opacity: 0.55, ...(literalColor ? { fill: literalColor } : {}) },
      encoding: {
        x: { field: "x0", type: "quantitative" },
        x2: { field: "x1", type: "quantitative" },
        y: { field: "height", type: "quantitative", title: label, axis: { format: "~s" } },
        y2: { value: 0 },
        ...(colorColumn != null
          ? { color: { field: "group", type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
          : {}),
        tooltip: tooltips(["height", "x0", "group"], { quantitative: ["height", "x0"] }),
      },
    };

    const layers = [barLayer] as Array<Record<string, unknown>>;

    if (args.curve !== "none" && curveRows.length > 0) {
      layers.push({
        data: { values: curveRows },
        mark: { type: "line", strokeWidth: 2 },
        encoding: {
          x: { field: "x", type: "quantitative" },
          y: { field: "y", type: "quantitative" },
          color: colorColumn != null ? { field: "group", type: "nominal" } : { value: literalColor ?? COLORS[0] },
        },
      });
    }

    if (args.rug) {
      for (const [i, [label, frame]] of groups.entries()) {
        layers.push({
          data: { values: frame },
          mark: { type: "tick", thickness: 1, opacity: 0.9 },
          encoding: {
            x: { field: args.x, type: "quantitative" },
            y: { value: 0 },
            color: literalColor ? { value: literalColor } : colorColumn != null ? { field: colorColumn, type: "nominal" } : { value: seriesColor(i, literalColor) },
          },
        });
      }
    }

    const spec: Record<string, unknown> = specSkeleton({ layer: layers });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);
