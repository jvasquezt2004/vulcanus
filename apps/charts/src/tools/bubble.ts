/** generate_bubble_plot: bubble scatter with size encoding. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, tooltips } from "../common";
import { COLORS, isContinuous, plottedRows, requireColumns, requireNumeric, resolveColor } from "../data";

export const bubbleTool = makeTool(
  "generate_bubble_plot",
  "Generate a bubble chart from a CSV dataset: two numeric axes with point size proportional to a third numeric column, often the sales of each order.",
  {
    x: z.string().describe("Name of the column to use for the x axis."),
    y: z.string().describe("Name of the column to use for the y axis."),
    size: z.string().describe("Name of the numeric column that sets the area of each bubble."),
    size_max: z.number().default(20).describe("Width, in pixels, of the largest bubble."),
    color: z.string().nullable().optional().describe("Either the name of a column to color points by, or a CSS color (e.g. 'red', '#ff8800') applied to every bubble."),
    hovername: z.string().nullable().optional().describe("Name of the column whose value appears at the top of every tooltip box when hovering. Optional, only used in the HTML output."),
  },
  async (args) => {
    const dataset = readDataset(args.dataset);
    requireColumns(dataset, args.x, args.y, args.size, args.hovername);
    const [colorColumn, literalColor] = resolveColor(dataset, args.color);
    requireNumeric(dataset, args.x, "place points on a bubble chart");
    requireNumeric(dataset, args.y, "place points on a bubble chart");
    requireNumeric(dataset, args.size, "size the bubbles");
    const sub = plottedRows(dataset.rows, args.x, args.y, args.size, colorColumn, args.hovername);
    const largest = Math.max(...sub.map((r) => r[args.size!] as number), 0);
    const continuous = colorColumn != null && isContinuous(sub.map((r) => r[colorColumn]));

    const spec: Record<string, unknown> = specSkeleton({
      data: { values: sub },
      mark: { type: "circle", filled: true, opacity: 0.75, stroke: "white", strokeWidth: 0.4 },
      encoding: {
        x: { field: args.x, type: "quantitative", title: args.x },
        y: { field: args.y, type: "quantitative", title: args.y },
        size: { field: args.size, type: "quantitative", title: args.size, scale: { range: [2, Math.max(2, args.size_max * args.size_max)] } },
        ...(colorColumn != null && continuous
          ? { color: { field: colorColumn, type: "quantitative", scale: { scheme: "viridis" }, legend: { title: colorColumn } } }
          : colorColumn != null
            ? { color: { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
            : literalColor
              ? { color: { value: literalColor } }
              : {}),
        tooltip: tooltips([args.x, args.y, args.size, colorColumn, args.hovername], { quantitative: [args.x, args.y, args.size] }),
      },
    });
    return await renderChart(args.out, args.title, args.png, spec);
  },
);

// exported for tests: guard the size-max clamping
export const __sizeRange = (sizeMax: number) => [2, Math.max(2, sizeMax * sizeMax)] as const;
