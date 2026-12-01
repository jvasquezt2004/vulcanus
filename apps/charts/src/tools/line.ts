/** generate_line_plot: line/spline/step/area/stacked_area with optional markers, dashes, gaps. */
import * as z from "zod";
import { makeTool } from "../toolkit";
import { specSkeleton, renderChart, readDataset, tooltips } from "../common";
import { COLORS, plottedRows, requireColumns, requireNumeric, resolveColor } from "../data";

const DASHES: Record<string, string> = {
  dot: "0 3",
  dash: "8 5",
  longdash: "14 6",
  dashdot: "10 4 2 4",
  longdashdot: "16 5 2 5",
};

export const lineTool = makeTool(
  "generate_line_plot",
  "Generate a line chart from a CSV dataset: a trend over time or along another ordered column, one line per series. Pick the subtype with `kind`: 'line' (straight segments), 'spline' (smooth), 'step' (stepped; step_shape picks hv/vh/hvh/vhv), 'area' (filled to zero) or 'stacked_area' (series stacked, needs color). Also supports markers, dashes, line width and connecting gaps. Rows are joined in file order, so sort the CSV first if it is not.",
  {
    x: z.string().describe("Name of the column for the x axis. Rows are joined in file order, so sort the CSV first if it is not."),
    y: z.string().describe("Name of the numeric column for the y axis."),
    color: z.string().nullable().optional().describe("Either the name of a column that splits the data into one line per value (a category or series id), or a CSS color (e.g. 'red', '#ff8800') applied to the single line."),
    kind: z.enum(["line", "spline", "step", "area", "stacked_area"]).default("line").describe("Line chart subtype: 'line' for straight segments, 'spline' for a smooth curve, 'step' for a stepped line (see step_shape), 'area' for a filled line, or 'stacked_area' for series stacked on top of each other (needs color set to a column)."),
    step_shape: z.enum(["hv", "vh", "hvh", "vhv"]).nullable().optional().describe("Only for kind='step': 'hv' (horizontal then vertical), 'vh' (vertical then horizontal), 'hvh' (horizontal-vertical-horizontal, centred) or 'vhv' (vertical-horizontal-vertical, centred). Defaults to 'hv'."),
    smoothness: z.number().default(1.0).describe("Only for kind='spline': curve tension from 0 (nearly straight) to 1.3 (very loose). Applied to the HTML output."),
    markers: z.boolean().default(false).describe("Also draw a dot at every data point."),
    dash: z.enum(["solid", "dot", "dash", "longdash", "dashdot", "longdashdot"]).nullable().optional().describe("Line pattern: 'solid' (default), 'dot', 'dash', 'longdash', 'dashdot' or 'longdashdot'."),
    width: z.number().default(2.5).describe("Line thickness in pixels."),
    connectgaps: z.boolean().default(false).describe("Connect the line across missing (NaN/empty) y values instead of leaving a gap."),
    hovername: z.string().nullable().optional().describe("Name of the column whose value appears at the top of every tooltip box when hovering. Optional, only used in the HTML output."),
  },
  async (args) => {
    const dataset = readDataset(args.dataset);
    requireColumns(dataset, args.x, args.hovername);
    requireNumeric(dataset, args.y, "draw a line");
    const [colorColumn, literalColor] = resolveColor(dataset, args.color);
    if (args.step_shape != null && args.kind !== "step") throw new Error("step_shape only applies to kind='step'; drop it or switch the kind");
    if (args.kind === "stacked_area" && colorColumn == null) {
      throw new Error("kind='stacked_area' needs color set to a column name so there are several series to stack; set color, or use kind='area' for a single filled line");
    }

    let sub = plottedRows(dataset.rows, args.x, colorColumn);
    if (args.connectgaps || args.kind === "spline" || args.kind === "step") {
      // a missing y would leave a gap; the chart still has the x/anchor row
      sub = sub.filter((row) => row[args.y] != null);
    }
    sub = sub.filter((row) => row[args.x] != null);
    if (sub.length === 0) throw new Error("No rows left to plot after dropping missing values in the used columns");

    const continuous = dataset.numeric.has(args.x);
    const xType = continuous ? "quantitative" : "ordinal";
    const colors: string[] = colorColumn == null && literalColor == null ? ["#636efa"] : COLORS;

    if (args.kind === "area" || args.kind === "stacked_area") {
      // Layers over one shared data: fill per series, then a stroke on top.
      const spec: Record<string, unknown> = specSkeleton({
        data: { values: sub },
        layer: [
          {
            data: { values: sub },
            mark: { type: "area", opacity: 0.6, stroke: "none" },
            encoding: {
              x: { field: args.x, type: xType, title: args.x },
              y: { field: args.y, type: "quantitative", stack: args.kind === "stacked_area" ? "zero" : null, title: args.y },
              ...(colorColumn != null
                ? { color: { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
                : literalColor
                  ? { color: { value: literalColor } }
                  : {}),
              tooltip: tooltips([args.x, args.y, colorColumn, args.hovername], { quantitative: [args.y] }),
            },
          },
          {
            data: { values: sub },
            mark: { type: "line", strokeWidth: args.width },
            encoding: {
              x: { field: args.x, type: xType, title: args.x },
              y: { field: args.y, type: "quantitative", stack: args.kind === "stacked_area" ? "zero" : null, title: args.y },
              ...(colorColumn != null
                ? { color: { field: colorColumn, type: "nominal" } }
                : literalColor
                  ? { color: { value: literalColor } }
                  : {}),
            },
          },
        ],
      });
      if (args.markers) {
        (spec.layer as unknown[]).push({
          data: { values: sub },
          mark: { type: "circle", size: 50, filled: true, stroke: "white", strokeWidth: 0.4, opacity: 0.6 },
          encoding: {
            x: { field: args.x, type: xType },
            y: { field: args.y, type: "quantitative", stack: args.kind === "stacked_area" ? "zero" : null },
            ...(colorColumn != null
              ? { color: { field: colorColumn, type: "nominal" } }
              : literalColor
                ? { color: { value: literalColor } }
                : { color: { value: colors[0] } }),
          },
        });
      }
      return await renderChart(args.out, args.title, args.png, spec);
    }

    const curve = args.kind === "spline" ? "monotoneX" : args.kind === "step" ? ({ hv: "step", vh: "step-before", hvh: "step-middle", vhv: "step-after" } as Record<string, string>)[args.step_shape ?? "hv"] : "linear";
    const dashStyle = args.dash && args.dash !== "solid" ? { strokeDasharray: DASHES[args.dash] } : {};

    const linesSpec: Record<string, unknown> = {
      type: "line",
      strokeWidth: args.width,
      stroke: literalColor ?? undefined,
      curve,
      ...dashStyle,
    };

    const spec: Record<string, unknown> = specSkeleton({
      data: { values: sub },
      mark: linesSpec,
      encoding: {
        x: { field: args.x, type: xType, title: args.x },
        y: { field: args.y, type: "quantitative", title: args.y },
        ...(colorColumn != null
          ? { color: { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
          : literalColor
            ? { color: { value: literalColor } }
            : {}),
        tooltip: tooltips([args.x, args.y, colorColumn, args.hovername], { quantitative: [args.y] }),
      },
    });

    if (args.markers) {
      const lineLayer: Record<string, unknown> = {
        data: { values: sub },
        mark: linesSpec,
        encoding: {
          x: { field: args.x, type: xType, title: args.x },
          y: { field: args.y, type: "quantitative", title: args.y },
          ...(colorColumn != null
            ? { color: { field: colorColumn, type: "nominal", scale: { range: COLORS }, legend: { title: colorColumn } } }
            : literalColor
              ? { color: { value: literalColor } }
              : {}),
          tooltip: tooltips([args.x, args.y, colorColumn, args.hovername], { quantitative: [args.y] }),
        },
      };
      spec.layer = [lineLayer, {
        data: { values: sub },
        mark: { type: "circle", size: 50, filled: true, stroke: "white", strokeWidth: 0.4 },
        encoding: {
          x: { field: args.x, type: xType },
          y: { field: args.y, type: "quantitative" },
          ...(colorColumn != null
            ? { color: { field: colorColumn, type: "nominal" } }
            : literalColor
              ? { color: { value: literalColor } }
              : { color: { value: colors[0] } }),
        },
      }] as never;
      delete spec.data;
      delete spec.mark;
      delete spec.encoding;
    }

    return await renderChart(args.out, args.title, args.png, spec);
  },
);
