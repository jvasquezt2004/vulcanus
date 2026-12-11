/** The 3d scatter: a Vega spec (Vega-Lite has no 3d) that projects the points and the axes box itself.
 *
 * Drag rotates the view in the HTML; the PNG shows the starting angle. Points are drawn far to near so
 * nearer ones cover farther ones. Axis titles and the data range sit on the box's edges.
 */
import { baseConfig } from "../common";
import { COLORS, isContinuous } from "../data";

export interface Scatter3dOptions {
  x: string;
  y: string;
  z: string;
  colorColumn: string | null;
  literalColor: string | null;
  size: string | null;
  sizeMax: number;
  hovername: string | null;
}

const WIDTH = 900;
const HEIGHT = 700;
const AZIMUTH = -0.9; // radians around the vertical axis
const ELEVATION = 0.45; // radians above the horizon

function range(values: number[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo === hi ? [lo - 1, hi + 1] : [lo, hi];
}

const short = (v: number) => (Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-2 && v !== 0) ? v.toExponential(2) : String(+v.toPrecision(4)));

export function scatter3dSpec(rows: Array<Record<string, unknown>>, o: Scatter3dOptions): Record<string, unknown> {
  const [x0, x1] = range(rows.map((r) => r[o.x] as number));
  const [y0, y1] = range(rows.map((r) => r[o.y] as number));
  const [z0, z1] = range(rows.map((r) => r[o.z] as number));
  const unit = (v: number, lo: number, hi: number) => ((v - lo) / (hi - lo)) * 2 - 1;
  const points = rows.map((r) => ({
    ...r,
    _u: unit(r[o.x] as number, x0, x1),
    _v: unit(r[o.y] as number, y0, y1),
    _w: unit(r[o.z] as number, z0, z1),
  }));

  // The 12 edges of the box, and labels: each axis title at the middle of one edge, its range at the ends.
  const corners = [-1, 1];
  const edges: Array<Record<string, number>> = [];
  for (const a of corners) for (const b of corners) {
    edges.push({ u: -1, v: a, w: b, u2: 1, v2: a, w2: b });
    edges.push({ u: a, v: -1, w: b, u2: a, v2: 1, w2: b });
    edges.push({ u: a, v: b, w: -1, u2: a, v2: b, w2: 1 });
  }
  // x along the floor edge v=-1, y along the floor edge u=+1, z up the vertical edge at u=-1, v=-1 (the left one
  // at the starting angle), its lower value lifted clear of x's.
  const labels = [
    { u: 0, v: -1.45, w: -1, text: o.x, bold: 1 },
    { u: -1, v: -1.18, w: -1.05, text: short(x0), bold: 0 },
    { u: 1, v: -1.18, w: -1.05, text: short(x1), bold: 0 },
    { u: 1.45, v: 0, w: -1, text: o.y, bold: 1 },
    { u: 1.18, v: -1, w: -1.05, text: short(y0), bold: 0 },
    { u: 1.18, v: 1, w: -1.05, text: short(y1), bold: 0 },
    { u: -1.35, v: -1.35, w: 0, text: o.z, bold: 1 },
    { u: -1.15, v: -1.15, w: -0.85, text: short(z0), bold: 0 },
    { u: -1.15, v: -1.15, w: 1, text: short(z1), bold: 0 },
  ];

  // Rotate around the vertical axis by alpha, tilt by beta, then scale into the view.
  const project = (u: string, v: string, w: string, prefix: string) => [
    { type: "formula", as: `${prefix}rx`, expr: `${u} * cos(alpha) - ${v} * sin(alpha)` },
    { type: "formula", as: `${prefix}ry`, expr: `${u} * sin(alpha) + ${v} * cos(alpha)` },
    { type: "formula", as: `${prefix}px`, expr: `width / 2 + scale3d * datum.${prefix}rx` },
    { type: "formula", as: `${prefix}py`, expr: `height / 2 - scale3d * (${w} * cos(beta) - datum.${prefix}ry * sin(beta))` },
    { type: "formula", as: `${prefix}depth`, expr: `datum.${prefix}ry * cos(beta) + ${w} * sin(beta)` },
  ];

  const continuous = o.colorColumn != null && isContinuous(rows.map((r) => r[o.colorColumn!]));
  const scales: Array<Record<string, unknown>> = [];
  let fill: Record<string, unknown> = { value: o.literalColor ?? COLORS[0] };
  const legends: Array<Record<string, unknown>> = [];
  if (o.colorColumn != null) {
    scales.push(
      continuous
        ? { name: "color", type: "linear", domain: { data: "points", field: o.colorColumn }, range: { scheme: "viridis" } }
        : { name: "color", type: "ordinal", domain: { data: "points", field: o.colorColumn }, range: COLORS },
    );
    fill = { scale: "color", field: o.colorColumn };
    legends.push(continuous ? { fill: "color", title: o.colorColumn, type: "gradient" } : { fill: "color", title: o.colorColumn, symbolType: "circle" });
  }
  let size: Record<string, unknown> = { value: 45 };
  if (o.size != null) {
    scales.push({ name: "size", type: "linear", zero: false, domain: { data: "points", field: o.size }, range: [12, Math.min(400, o.sizeMax * o.sizeMax)] });
    size = { scale: "size", field: o.size };
  }
  const tooltipFields = [o.hovername, o.x, o.y, o.z, o.size, o.colorColumn].filter((f, i, all): f is string => f != null && all.indexOf(f) === i);
  const tooltip = `{${tooltipFields.map((f) => `${JSON.stringify(f)}: datum[${JSON.stringify(f)}]`).join(", ")}}`;

  return {
    $schema: "https://vega.github.io/schema/vega/v6.json",
    width: WIDTH,
    height: HEIGHT,
    padding: 10,
    autosize: "pad",
    config: baseConfig(),
    signals: [
      { name: "scale3d", update: "min(width, height) * 0.32" },
      { name: "angles", value: [AZIMUTH, ELEVATION], on: [{ events: "mousedown", update: "[alpha, beta]" }] },
      { name: "start", value: [0, 0], on: [{ events: "mousedown", update: "xy()" }] },
      { name: "drag", value: null, on: [{ events: "[mousedown, window:mouseup] > window:mousemove", update: "xy()" }] },
      { name: "alpha", value: AZIMUTH, on: [{ events: { signal: "drag" }, update: "angles[0] + (drag[0] - start[0]) * 0.01" }] },
      { name: "beta", value: ELEVATION, on: [{ events: { signal: "drag" }, update: "clamp(angles[1] + (drag[1] - start[1]) * 0.01, -1.5, 1.5)" }] },
    ],
    data: [
      { name: "points", values: points, transform: project("datum._u", "datum._v", "datum._w", "_") },
      { name: "edges", values: edges, transform: [...project("datum.u", "datum.v", "datum.w", "a"), ...project("datum.u2", "datum.v2", "datum.w2", "b")] },
      { name: "labels", values: labels, transform: project("datum.u", "datum.v", "datum.w", "_") },
    ],
    scales,
    legends,
    marks: [
      {
        type: "rule",
        from: { data: "edges" },
        encode: { update: { x: { field: "apx" }, y: { field: "apy" }, x2: { field: "bpx" }, y2: { field: "bpy" }, stroke: { value: "#c8c8c8" }, strokeWidth: { value: 1 } } },
      },
      {
        type: "text",
        from: { data: "labels" },
        encode: {
          update: {
            x: { field: "_px" },
            y: { field: "_py" },
            text: { field: "text" },
            align: { value: "center" },
            baseline: { value: "middle" },
            fontSize: { signal: "datum.bold ? 13 : 10" },
            fontWeight: { signal: "datum.bold ? 'bold' : 'normal'" },
            fill: { signal: "datum.bold ? '#1f2430' : '#666666'" },
          },
        },
      },
      {
        type: "symbol",
        from: { data: "points" },
        sort: { field: "datum._depth", order: "ascending" },
        encode: {
          update: {
            x: { field: "_px" },
            y: { field: "_py" },
            shape: { value: "circle" },
            size,
            fill,
            fillOpacity: { value: 0.8 },
            stroke: { value: "white" },
            strokeWidth: { value: 0.4 },
            tooltip: { signal: tooltip },
          },
        },
      },
    ],
  };
}
