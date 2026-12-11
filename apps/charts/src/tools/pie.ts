/** generate_pie_plot: pie/donut with textinfo/textposition/hole/sort/pull.
 *
 * The geometry is computed here rather than by a Vega-Lite stack: slices go clockwise from 12 o'clock in the
 * data's order (largest first with sort), as plotly draws them, and labels and pulled-out slices need each
 * slice's angle anyway.
 */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset } from "../common";
import { COLORS, plottedRows, requireColumns, requireNumeric, resolveColor, compactNumber } from "../data";

const WIDTH = 600;
const HEIGHT = 520;
const RADIUS = 150;

export const pieTool = makeTool(
  "generate_pie_plot",
  "Generate a pie or donut chart from a CSV dataset: the share (proportion, percentage) each part takes of a whole. `hole` turns the pie into a donut, `pull` separates the slices, and `textinfo`/`textposition` control the labels.",
  {
    names: z.string().describe("Name of the column with the label of each slice."),
    values: z.string().describe("Name of the numeric column with each slice's size."),
    color: z.string().nullable().optional().describe("Either the name of a column that groups slices by color, or a CSS color applied to every slice. Defaults to `names`, so each slice gets its own color."),
    hole: z.number().min(0).max(0.95).default(0.0).describe("Radius of the centre hole as a fraction of the pie radius: 0 draws a pie, 0.4 a donut."),
    pull: z.number().min(0).max(1).default(0.0).describe("How far every slice is pulled away from the centre, as a fraction of the radius."),
    textinfo: z.enum(["label", "percent", "value", "label+percent", "label+value", "percent+value", "label+percent+value", "none"]).default("label+percent").describe("What to write on the slices: 'label', 'percent', 'value', any '+' combination of them, or 'none'."),
    textposition: z.enum(["inside", "outside", "auto", "none"]).default("auto").describe("Where the slice text goes: 'inside', 'outside', 'auto' (plotly decides per slice) or 'none'."),
    sort: z.boolean().default(true).describe("Order the slices from largest to smallest."),
  },
  async (args) => {
    const dataset = readDataset(args.dataset);
    requireColumns(dataset, args.names);
    requireNumeric(dataset, args.values, "size the slices");
    if (dataset.rows.some((r) => typeof r[args.values] === "number" && r[args.values] as number < 0)) {
      throw new Error(`Column '${args.values}' has negative values; a pie can only show non-negative sizes`);
    }
    const [colorColumn, literalColor] = resolveColor(dataset, args.color);

    let sub = plottedRows(dataset.rows, args.names, args.values, colorColumn);
    if (args.sort) sub = [...sub].sort((a, b) => (b[args.values] as number) - (a[args.values] as number));

    const total = sub.reduce((acc, row) => acc + (row[args.values] as number), 0);
    const centerX = WIDTH / 2;
    const centerY = HEIGHT / 2;
    const inner = args.hole * RADIUS;
    let angle = 0;
    const slices = sub.map((row) => {
      const label = String(row[args.names]);
      const value = row[args.values] as number;
      const share = total > 0 ? value / total : 0;
      const start = angle;
      angle += share * 2 * Math.PI;
      const mid = (start + angle) / 2;
      // Vega's angles start at 12 o'clock and run clockwise: the direction of angle t is (sin t, -cos t).
      const dx = Math.sin(mid);
      const dy = -Math.cos(mid);
      const offset = args.pull * RADIUS;
      const parts: string[] = [];
      if (args.textinfo.includes("label")) parts.push(label);
      if (args.textinfo.includes("percent")) parts.push(`${(share * 100).toFixed(1)}%`);
      if (args.textinfo.includes("value")) parts.push(compactNumber(value));
      // 'auto' writes inside a slice wide enough for its text, outside otherwise.
      const wide = (angle - start) * ((RADIUS + inner) / 2) > 7 * Math.max(...parts.map((p) => p.length), 1);
      const outside = args.textposition === "outside" || (args.textposition === "auto" && !wide);
      const textRadius = outside ? RADIUS * 1.08 + offset : (RADIUS + inner) / 2 + offset;
      return {
        ...row,
        _label: label,
        _value: value,
        _percent_text: `${(share * 100).toFixed(1)}%`,
        _text: parts.join(" · "),
        _t0: start,
        _t1: angle,
        _cx: centerX + dx * offset,
        _cy: centerY + dy * offset,
        _tx: centerX + dx * textRadius,
        _ty: centerY + dy * textRadius,
        _align: outside ? (dx > 0.15 ? "left" : dx < -0.15 ? "right" : "center") : "center",
        _inside: outside ? 0 : 1,
      };
    });

    const colorField = colorColumn ?? args.names;
    const arcLayer: Record<string, unknown> = {
      data: { values: slices },
      mark: { type: "arc", innerRadius: inner, outerRadius: RADIUS, stroke: "white", strokeWidth: 1 },
      encoding: {
        theta: { field: "_t0", type: "quantitative", scale: null },
        theta2: { field: "_t1" },
        x: { field: "_cx", type: "quantitative", scale: null },
        y: { field: "_cy", type: "quantitative", scale: null },
        color: literalColor
          ? { value: literalColor }
          : { field: colorField, type: "nominal", sort: null, scale: { range: COLORS }, legend: { title: colorField } },
        tooltip: [
          { field: "_label", type: "nominal", title: args.names },
          { field: "_value", type: "quantitative", format: ",", title: args.values },
          { field: "_percent_text", type: "nominal", title: "percent" },
        ],
      },
    };
    const layers: Array<Record<string, unknown>> = [arcLayer];
    if (args.textinfo !== "none" && args.textposition !== "none") {
      // Alignment is a mark property, not a channel: one text layer per alignment.
      for (const align of ["left", "right", "center"] as const) {
        const labelled = slices.filter((s) => s._t1 > s._t0 && s._align === align);
        if (!labelled.length) continue;
        layers.push({
          data: { values: labelled },
          mark: { type: "text", align, baseline: "middle", fontSize: 12, fontWeight: "bold" },
          encoding: {
            x: { field: "_tx", type: "quantitative", scale: null },
            y: { field: "_ty", type: "quantitative", scale: null },
            text: { field: "_text" },
            color: { condition: { test: "datum._inside", value: "white" }, value: "#1f2430" },
          },
        });
      }
    }

    const spec: Record<string, unknown> = specSkeleton({ width: WIDTH, height: HEIGHT, layer: layers });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);
