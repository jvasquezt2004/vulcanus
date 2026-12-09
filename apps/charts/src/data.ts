/** Shared chart math, colors and error shapes — the port of charts_mcp/output.py. */
import * as fs from "node:fs";
import * as path from "node:path";

/** plotly's default color sequence, so the PNG matches the HTML. */
export const COLORS = ["#636efa", "#EF553B", "#00cc96", "#ab63fa", "#FFA15A", "#19d3f3",
  "#FF6692", "#B6E854", "#FF97FF", "#FECB52"];

const COLOR_NAMES = new Set([
  "aliceblue", "antiquewhite", "aqua", "aquamarine", "azure", "beige", "bisque", "black", "blue",
  "blueviolet", "brown", "burlywood", "cadetblue", "chartreuse", "chocolate", "coral", "cornflowerblue",
  "cornsilk", "crimson", "cyan", "darkblue", "darkcyan", "darkgoldenrod", "darkgray", "darkgreen",
  "darkgrey", "darkkhaki", "darkmagenta", "darkolivegreen", "darkorange", "darkorchid", "darkred",
  "darksalmon", "darkseagreen", "darkslateblue", "darkslategrey", "darkslategray", "darkturquoise",
  "darkviolet", "deeppink", "deepskyblue", "dimgray", "dimgrey", "dodgerblue", "firebrick", "floralwhite",
  "forestgreen", "fuchsia", "gainsboro", "ghostwhite", "gold", "goldenrod", "gray", "green", "greenyellow",
  "grey", "honeydew", "hotpink", "indianred", "indigo", "ivory", "khaki", "lavender", "lavenderblush",
  "lawngreen", "lemonchiffon", "lightblue", "lightcoral", "lightcyan", "lightgoldenrodyellow",
  "lightgray", "lightgreen", "lightgrey", "lightpink", "lightsalmon", "lightseagreen", "lightskyblue",
  "lightslategray", "lightslategrey", "lightsteelblue", "lightyellow", "lime", "limegreen", "linen",
  "magenta", "maroon", "mediumaquamarine", "mediumblue", "mediumorchid", "mediumpurple", "mediumseagreen",
  "mediumslateblue", "mediumspringgreen", "mediumturquoise", "mediumvioletred", "midnightblue",
  "mintcream", "mistyrose", "moccasin", "navajowhite", "navy", "oldlace", "olive", "olivedrab", "orange",
  "orangered", "orchid", "palegoldenrod", "palegreen", "paleturquoise", "palevioletred", "papayawhip",
  "peachpuff", "peru", "pink", "plum", "powderblue", "purple", "rebeccapurple", "red", "rosybrown",
  "royalblue", "saddlebrown", "salmon", "sandybrown", "seagreen", "seashell", "sienna", "silver",
  "skyblue", "slateblue", "slategray", "slategrey", "snow", "springgreen", "steelblue", "tan",
  "teal", "thistle", "tomato", "turquoise", "violet", "wheat", "white", "whitesmoke", "yellow", "yellowgreen",
]);

/** The matplotlib/plotly is_color_like check (a subset of the full test). */
export function isCssColor(value: string): boolean {
  const trimmed = value.trim();
  if (COLOR_NAMES.has(trimmed.toLowerCase())) return true;
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) return true;
  if (/^(rgb|hsl)a?\(\s*[0-9.]+\s*[,%]/i.test(trimmed)) return true;
  return false;
}

export function requireColumns(dataset: { columns: string[] }, ...columns: (string | null | undefined)[]): void {
  for (const column of columns) {
    if (column != null && !dataset.columns.includes(column)) {
      throw new Error(`Column '${column}' is not in the dataset. Available columns: ${dataset.columns.join(", ")}`);
    }
  }
}

/** `dtype` strings emulate pandas: int64 for whole numbers, float64 otherwise, object otherwise. */
export function dtypeOf(values: unknown[]): string {
  const present = values.filter((v) => v != null);
  if (present.length === 0) return "object";
  if (present.every((v) => typeof v === "number")) {
    return present.every((v) => Number.isInteger(v)) ? "int64" : "float64";
  }
  return "object";
}

export function requireNumeric(dataset: { columns: string[]; rows: Array<Record<string, unknown>>; numeric: Set<string> }, column: string, purpose: string, hint = ""): void {
  requireColumns(dataset, column);
  const values = dataset.rows.map((row) => row[column]);
  if (!dataset.numeric.has(column)) {
    throw new Error(`Column '${column}' must be numeric to ${purpose}; got dtype '${dtypeOf(values)}'${hint ? ". " + hint : ""}`);
  }
}

export function resolveColor(dataset: { columns: string[] }, color: string | null | undefined): [string | null, string | null] {
  if (color == null) return [null, null];
  if (dataset.columns.includes(color)) return [color, null];
  if (!isCssColor(color)) {
    throw new Error(
      `'${color}' is neither a column in the dataset nor a CSS color. Available columns: ${dataset.columns.join(", ")}`,
    );
  }
  return [null, color];
}

/** (label, rows) per value of the color column, in file order unless `sort` is set. */
export function colorGroups(rows: Array<Record<string, unknown>>, colorColumn: string | null | undefined, sort = false): Array<[string, Array<Record<string, unknown>>]> {
  if (colorColumn == null) return [["", rows]];
  const groups = new Map<string, Array<Record<string, unknown>>>();
  for (const row of rows) {
    const key = String(row[colorColumn]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const keys = sort ? [...groups.keys()].sort((a, b) => a.localeCompare(b)) : [...groups.keys()];
  return keys.map((key) => [key, groups.get(key)!] as [string, Array<Record<string, unknown>>]);
}

/** Keep the rows where every column the drawing reads has a value. */
export function plottedRows(rows: Array<Record<string, unknown>>, ...columns: (string | null | undefined)[]): Array<Record<string, unknown>> {
  const kept = rows.filter((row) => columns.every((column) => column == null || row[column] != null));
  if (kept.length === 0) {
    throw new Error("No rows left to plot after dropping missing values in the used columns");
  }
  return kept;
}

export function seriesColor(index: number, literalColor: string | null = null): string {
  return literalColor || COLORS[index % COLORS.length]!;
}

export function compactNumber(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1000) return `${pythonG(value / 1000)}k`;
  return pythonG(value);
}

/** Python's `:g` format (up to 6 significant digits), approximate. */
export function pythonG(value: number): string {
  if (value === 0) return "0";
  const abs = Math.abs(value);
  const digits = abs.toPrecision(6);
  let text = String(Number(digits));
  // match Python's trailing-zero trimming
  if (text.includes(".")) text = text.replace(/0+$/, "").replace(/\.$/, "");
  return text;
}

/**
 * x_values: numbers stay numbers; text is factored at 0..n-1 (labels returned for the ticks).
 * Only used for the PNG frame's numeric positioning.
 */
export function xValues(series: Array<unknown>): { values: number[]; labels: string[] | null } {
  const present = series.filter((v) => v != null);
  if (present.length > 0 && present.every((v) => typeof v === "number")) {
    return { values: present as number[], labels: null };
  }
  const labels: string[] = [];
  const index = new Map<string, number>();
  const values = series.map((raw) => {
    const key = String(raw);
    if (!index.has(key)) {
      index.set(key, labels.length);
      labels.push(key);
    }
    return index.get(key)!;
  });
  return { values, labels };
}

/** A bar thickness that leaves a gap between categories or the closest numbers on a numeric axis. */
export function barWidth(positions: number[], labels: string[] | null): number {
  if (labels != null) return 0.8;
  const unique = [...new Set(positions)].sort((a, b) => a - b);
  if (unique.length < 2) return 0.8;
  let minGap = Infinity;
  for (let i = 1; i < unique.length; i++) minGap = Math.min(minGap, unique[i]! - unique[i - 1]!);
  return minGap === Infinity ? 0.8 : 0.8 * minGap;
}

export interface ChartOutputs {
  png: string;
  html: string;
}

export function outputs(out: string): ChartOutputs {
  const outPath = path.resolve(out);
  const parent = path.dirname(outPath);
  fs.mkdirSync(parent, { recursive: true });
  return { png: path.join(parent, `${path.basename(outPath, path.extname(outPath))}.png`),
           html: path.join(parent, `${path.basename(outPath, path.extname(outPath))}.html`) };
}

/** True when the series is numeric AND has more than MAX_LEGEND_GROUPS distinct values. */
export const MAX_LEGEND_GROUPS = 20;
export function isContinuous(series: Array<unknown>): boolean {
  const present = series.filter((v) => v != null);
  if (present.length === 0) return false;
  if (!present.every((v) => typeof v === "number")) return false;
  return new Set(present).size > MAX_LEGEND_GROUPS;
}

/** marker sizes in area units, scaled as plotly does: area ∝ value; the largest scales to size_max. */
export function markerSizes(values: number[], sizeMax: number): number[] {
  const clipped = values.map((v) => Math.max(0, v));
  const largest = Math.max(...clipped, 0);
  if (largest <= 0) return clipped;
  return clipped.map((v) => (sizeMax ** 2 * v) / largest);
}
