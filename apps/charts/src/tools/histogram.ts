/** generate_histogram_plot: full-width bins drawn as rects on a quantitative x axis. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, tooltips } from "../common";
import { COLORS, plottedRows, requireNumeric, resolveColor, seriesColor } from "../data";
import { binEdges, binIndex } from "./grid";
import { colorGroups } from "../data";

const AGG: Record<string, (v: number[]) => number> = {
  sum: (v) => v.reduce((a, b) => a + b, 0),
  avg: (v) => v.reduce((a, b) => a + b, 0) / v.length,
  min: (v) => Math.min(...v),
  max: (v) => Math.max(...v),
};

const HEIGHT_FACTORS: Record<string, (count: number, width: number) => number> = {
  count: () => 1,
  percent: (count) => 100.0 / count,
  probability: (count) => 1.0 / count,
  density: (_count, width) => 1.0 / width,
  "probability density": (count, width) => 1.0 / (count * width),
};

export const histogramTool = makeTool(
  "generate_histogram_plot",
  "Generate a histogram from a CSV dataset: how often each range of values occurs, with one numeric column's distribution split into `nbins` bins, colored per group, normalized (count, percent, probability, density) and optionally cumulative. Bars can aggregate the y column with `histfunc` instead of counting rows.",
  {
    x: z.string().describe("Name of the numeric column whose distribution the bars show."),
    y: z.string().nullable().optional().describe("Numeric column to aggregate inside each bin when histfunc is not 'count' (e.g. the sales of each order). Optional and unused for counting rows."),
    color: z.string().nullable().optional().describe("Either the name of a column that draws one histogram per value, or a CSS color applied to every bar."),
    histfunc: z.enum(["count", "sum", "avg", "min", "max"]).default("count").describe("How rows in a bin are combined: 'count' counts them, while 'sum', 'avg', 'min' and 'max' aggregate the y column."),
    histnorm: z.enum(["count", "percent", "probability", "density", "probability density"]).default("count").describe("What the bar heights mean: 'count', 'percent', 'probability', 'density' or 'probability density'."),
    nbins: z.number().default(20).describe("How many bins to split the x values into."),
    barmode: z.enum(["group", "stack", "overlay", "relative"]).default("group").describe("How colored histograms share the plot: 'group' side by side, 'overlay' translucent, 'stack' on top of each other, or 'relative' like stack."),
    orientation: z.enum(["v", "h"]).default("v").describe("'v' for vertical bars, 'h' for horizontal ones."),
    cumulative: z.boolean().default(false).describe("Add each bin to the ones before it instead of drawing it on its own."),
    text_auto: z.boolean().default(false).describe("Write each bar's value on the bar."),
  },
  async (args) => {
    const dataset = readDataset(args.dataset);
    requireNumeric(dataset, args.x, "bin it into a histogram", "Use generate_bar_plot to count categories.");
    if (args.histfunc !== "count") {
      if (args.y == null) throw new Error(`histfunc='${args.histfunc}' aggregates the y column, so pass y as well`);
      requireNumeric(dataset, args.y, "aggregate it");
      if (args.histnorm !== "count") throw new Error("histnorm only applies when histfunc='count'; keep the heights as counts for an aggregation");
    }
    if (args.cumulative && args.histfunc !== "count" && args.histfunc !== "sum") {
      throw new Error("cumulative only applies to counts and sums; avg, min and max have no meaningful running total");
    }
    const [colorColumn, literalColor] = resolveColor(dataset, args.color);

    const sub = plottedRows(dataset.rows, args.x, args.y, colorColumn);
    const xVals = sub.map((r) => r[args.x] as number);
    const edges = binEdges(Math.min(...xVals), Math.max(...xVals), args.nbins);
    const width = edges[1]! - edges[0]!;

    const seriesRows: Array<Record<string, unknown>> = [];
    const groups = colorGroups(sub, colorColumn);
    for (const [i, [label, frame]] of groups.entries()) {
      const heights = new Array(args.nbins).fill(0) as number[];
      if (args.histfunc === "count") {
        const counts = new Array(args.nbins).fill(0) as number[];
        for (const v of frame.map((r) => r[args.x] as number)) {
          const idx = binIndex(v, edges);
          if (idx >= 0) counts[idx]! += 1;
        }
        const factor = HEIGHT_FACTORS[args.histnorm]!(frame.length, width);
        for (let k = 0; k < args.nbins; k++) heights[k] = counts[k]! * factor;
      } else {
        const perBin = new Map<number, number[]>();
        for (const row of frame) {
          const idx = binIndex(row[args.x] as number, edges);
          if (idx < 0) continue;
          const yVal = row[args.y!] as number;
          if (!Number.isFinite(yVal)) continue;
          if (!perBin.has(idx)) perBin.set(idx, []);
          perBin.get(idx)!.push(yVal);
        }
        for (const [idx, vals] of perBin) heights[idx] = AGG[args.histfunc]!(vals);
      }
      if (args.cumulative) {
        const cumsum = [...heights];
        for (let k = 1; k < args.nbins; k++) cumsum[k]! += cumsum[k - 1]!;
        for (let k = 0; k < args.nbins; k++) heights[k] = cumsum[k]!;
      }
      for (let k = 0; k < args.nbins; k++) {
        seriesRows.push({
          x0: edges[k]!,
          x1: edges[k + 1]!,
          xc: (edges[k]! + edges[k + 1]!) / 2,
          height: heights[k]!,
          group: label,
          _color: seriesColor(i, literalColor),
        });
      }
    }

    const label = args.histfunc === "count" ? args.histnorm : `${args.histfunc}(${args.y})`;
    const stacked = args.barmode === "stack" || args.barmode === "relative";

    const barMark = {
      type: "rect",
      opacity: args.barmode === "overlay" ? 0.55 : 1,
      ...(literalColor ? { fill: literalColor } : {}),
    };

    const barLayer: Record<string, unknown> = {
      data: { values: seriesRows },
      mark: barMark,
      encoding: args.orientation === "v"
        ? {
            x: { field: "x0", type: "quantitative" },
            x2: { field: "x1", type: "quantitative" },
            y: { field: "height", type: "quantitative", title: label, axis: { format: "~s" }, ...(stacked ? { stack: "zero" } : {}) },
            y2: { value: 0 },
            ...(colorColumn != null && args.barmode !== "overlay"
              ? { color: { field: "group", type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
              : {}),
            tooltip: tooltips(["height", "x0", "group"], { quantitative: ["height", "x0"] }),
          }
        : {
            y: { field: "xc", type: "quantitative", title: args.x, axis: { labelAngle: -30, format: "~s" } },
            x: { field: "height", type: "quantitative", title: label, axis: { format: "~s" }, ...(stacked ? { stack: "zero" } : {}) },
            x2: { value: 0 },
            ...(colorColumn != null && args.barmode !== "overlay"
              ? { color: { field: "group", type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
              : {}),
            tooltip: tooltips(["height", "xc", "group"], { quantitative: ["height", "xc"] }),
          },
    };

    const layers = [barLayer] as Array<Record<string, unknown>>;
    if (args.text_auto) {
      layers.push({
        data: { values: seriesRows },
        mark: { type: "text", fontSize: 9, fill: "#1f2430" },
        encoding: args.orientation === "v"
          ? {
              x: { field: "xc", type: "quantitative" },
              y: { field: "height", type: "quantitative" },
              text: { field: "height", type: "quantitative", format: "~s" },
            }
          : {
              x: { field: "height", type: "quantitative" },
              y: { field: "xc", type: "quantitative" },
              text: { field: "height", type: "quantitative", format: "~s" },
            },
      });
    }

    const spec: Record<string, unknown> = specSkeleton({ layer: layers });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);
