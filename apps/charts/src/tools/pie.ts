/** generate_pie_plot: pie/donut with textinfo/textposition/hole/sort. Pull rejected. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset } from "../common";
import { COLORS, plottedRows, requireColumns, requireNumeric, resolveColor, compactNumber } from "../data";

export const pieTool = makeTool(
  "generate_pie_plot",
  "Generate a pie or donut chart from a CSV dataset: the share (proportion, percentage) each part takes of a whole. `hole` turns the pie into a donut, `pull` separates the slices, and `textinfo`/`textposition` control the labels.",
  {
    names: z.string().describe("Name of the column with the label of each slice."),
    values: z.string().describe("Name of the numeric column with each slice's size."),
    color: z.string().nullable().optional().describe("Either the name of a column that groups slices by color, or a CSS color applied to every slice. Defaults to `names`, so each slice gets its own color."),
    hole: z.number().default(0.0).describe("Radius of the centre hole as a fraction of the pie radius: 0 draws a pie, 0.4 a donut."),
    pull: z.number().default(0.0).describe("How far every slice is pulled away from the centre, as a fraction of the radius."),
    textinfo: z.enum(["label", "percent", "value", "label+percent", "label+value", "percent+value", "label+percent+value", "none"]).default("label+percent").describe("What to write on the slices: 'label', 'percent', 'value', any '+' combination of them, or 'none'."),
    textposition: z.enum(["inside", "outside", "auto", "none"]).default("auto").describe("Where the slice text goes: 'inside', 'outside', 'auto' (plotly decides per slice) or 'none'."),
    sort: z.boolean().default(true).describe("Order the slices from largest to smallest."),
  },
  async (args) => {
    if (args.pull > 0) throw new Error("pull is not supported by the Bun port; use the Python charts fallback (apps/charts-mcp) for pull");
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
    const withText = sub.map((row) => {
      const label = String(row[args.names]);
      const value = row[args.values] as number;
      const percent = total > 0 ? (value / total) * 100 : 0;
      const parts: string[] = [];
      if (args.textinfo.includes("label")) parts.push(label);
      if (args.textinfo.includes("percent")) parts.push(`${percent.toFixed(1)}%`);
      if (args.textinfo.includes("value")) parts.push(compactNumber(value));
      return {
        ...row,
        _label: label,
        _percent: percent,
        _value: value,
        _text: parts.join(" · "),
        _percent_text: `${percent.toFixed(1)}%`,
      };
    });

    const textLayer = args.textinfo !== "none" && args.textposition !== "none" ? {
      data: { values: withText },
      mark: { type: "text", align: "center", dy: -8, fontSize: 12, fontWeight: "bold", fill: "white" },
      encoding: {
        theta: { field: "_value", type: "quantitative", stack: "zero" },
        text: { field: "_text" },
      },
    } : null;

    const arcLayer: Record<string, unknown> = {
      data: { values: withText },
      mark: { type: "arc", innerRadius: args.hole <= 0 ? 0 : Math.round(args.hole * 120), outerRadius: 115 },
      encoding: {
        theta: { field: "_value", type: "quantitative", stack: "zero" },
        ...(colorColumn != null
          ? { color: { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
          : literalColor
            ? { color: { value: literalColor } }
            : { color: { field: "_label", type: "nominal", scale: { range: COLORS } } }),
        tooltip: [
          { field: "_label", type: "nominal", title: "name" },
          { field: "_value", type: "quantitative", format: ",", title: "value" },
          { field: "_percent_text", type: "nominal", title: "percent" },
        ],
      },
    };

    const spec: Record<string, unknown> = specSkeleton({
      width: 600,
      height: 520,
      layer: textLayer ? [arcLayer, textLayer] : [arcLayer],
    });

    return await renderChart(args.out, args.title, args.png, spec);
  },
);
