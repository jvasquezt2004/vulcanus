/** generate_box_plot: quartiles, whiskers and outliers per category, optionally split by color, notched, with means.
 *
 * Drawn from statistics computed here (Vega-Lite's boxplot mark has no notches or means): each box sits at a
 * numeric position (category index, plus an offset when color splits it) on an axis labelled with the
 * categories. The value axis may be logarithmic.
 */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset } from "../common";
import { COLORS, plottedRows, requireColumns, requireNumeric, resolveColor } from "../data";
import { boxStats } from "../stats";

const short = (v: number) => +v.toPrecision(6);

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
    const dataset = readDataset(args.dataset);
    requireColumns(dataset, args.x);
    requireNumeric(dataset, args.y, "summarize it with a box");
    if (args.log && dataset.rows.some((r) => typeof r[args.y] === "number" && (r[args.y] as number) <= 0)) {
      throw new Error(`Column '${args.y}' has non-positive values, which a log value axis cannot show`);
    }
    const [colorColumn, literalColor] = resolveColor(dataset, args.color);
    const sub = plottedRows(dataset.rows, args.y, args.x, colorColumn);

    // With x, color splits each category into side-by-side boxes; without it, color is the category.
    const catAxis = args.x ?? colorColumn;
    const split = args.x != null ? colorColumn : null;
    const legendField = colorColumn;
    const firstSeen = (field: string | null) => (field == null ? [""] : [...new Set(sub.map((r) => String(r[field])))]);
    const categories = firstSeen(catAxis);
    const splits = firstSeen(split);
    const slot = 0.8 / splits.length;
    const half = slot * 0.4;

    const boxes: Array<Record<string, unknown>> = [];
    const outline: Array<Record<string, unknown>> = [];
    const points: Array<Record<string, unknown>> = [];
    for (const [i, category] of categories.entries()) {
      for (const [j, part] of splits.entries()) {
        const rows = sub.filter((r) => (catAxis == null || String(r[catAxis]) === category) && (split == null || String(r[split]) === part));
        if (!rows.length) continue;
        const values = rows.map((r) => r[args.y] as number);
        const s = boxStats(values);
        const center = i - 0.4 + slot * (j + 0.5);
        const id = `${i}:${j}`;
        const legend = legendField == null ? {} : { _legend: String(rows[0]![legendField]) };
        boxes.push({
          _id: id, _c: center, _l: center - half, _r: center + half, _ml: center - half * (args.notched ? 0.5 : 1), _mr: center + half * (args.notched ? 0.5 : 1),
          q1: short(s.q1), median: short(s.median), q3: short(s.q3), low: short(s.low), high: short(s.high), mean: short(s.mean), n: s.n,
          ...legend,
        });
        // The body's outline from q1 to q3 (values rising, which is the order the area joins them in); a notch
        // narrows it to half width at the median.
        const notchLow = Math.max(s.q1, s.notchLow);
        const notchHigh = Math.min(s.q3, s.notchHigh);
        const profile: Array<[number, number]> = args.notched
          ? [[s.q1, 1], [notchLow, 1], [s.median, 0.5], [notchHigh, 1], [s.q3, 1]]
          : [[s.q1, 1], [s.q3, 1]];
        profile.forEach(([v, width]) => outline.push({ _id: id, _v: v, _a: center - half * width, _b: center + half * width, ...legend }));
        const wanted = args.points === "all" ? rows : args.points === "none" ? [] : rows.filter((r) => s.isOutlier(r[args.y] as number));
        wanted.forEach((r, k) => {
          // 'all' spreads the points across the box (deterministically), outliers sit on its centre line.
          const jitter = args.points === "all" ? (((k * 7919) % 101) / 100 - 0.5) * half * 1.2 : 0;
          points.push({ ...r, _p: center + jitter, ...legend });
        });
      }
    }

    const vertical = args.orientation === "v";
    const [pos, pos2, val, val2] = vertical ? (["x", "x2", "y", "y2"] as const) : (["y", "y2", "x", "x2"] as const);
    const labels = JSON.stringify(categories);
    const positionScale = { domain: [-0.5, categories.length - 0.5], nice: false, zero: false };
    const positionAxis = catAxis == null
      ? { title: null, labels: false, ticks: false, grid: false }
      : { title: catAxis, values: categories.map((_, i) => i), labelExpr: `${labels}[datum.value]`, grid: false, ...(vertical ? { labelAngle: -30 } : {}) };
    const valueScale = args.log ? { type: "log" } : { zero: false };
    const position = (field: string) => ({ field, type: "quantitative", scale: positionScale, axis: positionAxis });
    const value = (field: string) => ({ field, type: "quantitative", scale: valueScale, title: args.y });
    const color = legendField != null
      ? { field: "_legend", type: "nominal", sort: null, scale: { range: COLORS }, legend: { title: legendField } }
      : { value: literalColor ?? COLORS[0] };
    const stats = ["q1", "median", "q3", "low", "high", "mean", "n"].map((f) => ({ field: f, type: "quantitative" }));

    const layers: Array<Record<string, unknown>> = [
      // whiskers, then their caps
      { data: { values: boxes }, mark: { type: "rule", color: "#555555" }, encoding: { [pos]: position("_c"), [val]: value("low"), [val2]: { field: "q1" } } },
      { data: { values: boxes }, mark: { type: "rule", color: "#555555" }, encoding: { [pos]: position("_c"), [val]: value("q3"), [val2]: { field: "high" } } },
      ...["low", "high"].map((f) => ({ data: { values: boxes }, mark: { type: "rule", color: "#555555" }, encoding: { [pos]: position("_ml"), [pos2]: { field: "_mr" }, [val]: value(f) } })),
      // the body
      {
        data: { values: outline },
        mark: { type: "area", orient: vertical ? "horizontal" : "vertical", fillOpacity: 0.45, strokeWidth: 1.5, stroke: "#333333", strokeOpacity: 0.6 },
        encoding: { [val]: value("_v"), [pos]: position("_a"), [pos2]: { field: "_b" }, detail: { field: "_id" }, color },
      },
      // invisible boxes carrying the tooltips
      { data: { values: boxes }, mark: { type: "rect", opacity: 0 }, encoding: { [pos]: position("_l"), [pos2]: { field: "_r" }, [val]: value("q1"), [val2]: { field: "q3" }, tooltip: stats } },
      // the median, and the mean when asked
      { data: { values: boxes }, mark: { type: "rule", color: "#1f2430", strokeWidth: 2 }, encoding: { [pos]: position("_ml"), [pos2]: { field: "_mr" }, [val]: value("median") } },
    ];
    if (args.boxmean) {
      layers.push({ data: { values: boxes }, mark: { type: "rule", color: "#1f2430", strokeWidth: 1.5, strokeDash: [5, 3] }, encoding: { [pos]: position("_l"), [pos2]: { field: "_r" }, [val]: value("mean") } });
    }
    if (points.length) {
      layers.push({
        data: { values: points },
        mark: { type: "circle", size: 30, filled: true, opacity: 0.8 },
        encoding: { [pos]: position("_p"), [val]: value(args.y), color, tooltip: [{ field: args.y, type: "quantitative" }, ...(catAxis ? [{ field: catAxis }] : [])] },
      });
    }

    const spec: Record<string, unknown> = specSkeleton({ layer: layers });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);
