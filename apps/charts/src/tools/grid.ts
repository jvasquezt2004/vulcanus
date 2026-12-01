/** Shared grid helpers for the grid-chart tools (contour, heatmap, imshow, hist2d). */

export interface GridRow {
  x: string; // x label (category or bin center)
  y: string; // y label (category or bin center)
  value: number;
  xLabel?: string; // raw x when numeric (not needed for grids)
}

/** Pivot long (x, y, z) rows into one row per cell, averaging repeated cells. */
export function matrix(rows: Array<Record<string, unknown>>, x: string, y: string, z: string, sort = false): { rows: Array<Record<string, unknown>>; xs: string[]; ys: string[] } {
  const xsSet = new Set<string>();
  const ysSet = new Set<string>();
  const cellValues = new Map<string, number[]>();
  for (const row of rows) {
    const xLabel = String(row[x]);
    const yLabel = String(row[y]);
    xsSet.add(xLabel);
    ysSet.add(yLabel);
    const key = `${yLabel}||${xLabel}`;
    if (!cellValues.has(key)) cellValues.set(key, []);
    cellValues.get(key)!.push(row[z] as number);
  }
  const xs = sort ? [...xsSet].sort() : [...xsSet];
  const ys = sort ? [...ysSet].sort() : [...ysSet];
  const out: Array<Record<string, unknown>> = [];
  for (const yLabel of ys) {
    for (const xLabel of xs) {
      const values = cellValues.get(`${yLabel}||${xLabel}`);
      if (!values || values.length === 0) continue;
      out.push({ x: xLabel, y: yLabel, value: values.reduce((a, b) => a + b, 0) / values.length });
    }
  }
  return { rows: out, xs, ys };
}

/** Bin numeric rows into a 2D grid (count or aggregated) and return one row per cell + numeric bin centers. */
export function rectGrid(rows: Array<Record<string, unknown>>, x: string, y: string, z: string | null, nbinsx: number, nbinsy: number, histfunc: "count" | "sum" | "avg" | "min" | "max"): { rows: Array<Record<string, unknown>>; xBins: number[]; yBins: number[] } {
  const xVals = rows.map((r) => r[x] as number).filter((v) => Number.isFinite(v));
  const yVals = rows.map((r) => r[y] as number).filter((v) => Number.isFinite(v));
  const xMin = Math.min(...xVals);
  const xMax = Math.max(...xVals);
  const yMin = Math.min(...yVals);
  const yMax = Math.max(...yVals);
  const xEdges = binEdges(xMin, xMax, nbinsx);
  const yEdges = binEdges(yMin, yMax, nbinsy);
  const cellValues = new Map<string, number[]>();
  for (const row of rows) {
    const xi = binIndex(row[x] as number, xEdges);
    const yi = binIndex(row[y] as number, yEdges);
    if (xi < 0 || yi < 0) continue;
    const key = `${yi}|${xi}`;
    if (!cellValues.has(key)) cellValues.set(key, []);
    if (histfunc === "count") {
      cellValues.get(key)!.push(1);
    } else {
      const v = row[z!] as number;
      if (Number.isFinite(v)) cellValues.get(key)!.push(v);
    }
  }
  const centers = (edges: number[]) => edges.slice(0, -1).map((e, i) => (e + edges[i + 1]!) / 2);
  const xCenters = centers(xEdges);
  const yCenters = centers(yEdges);
  const out: Array<Record<string, unknown>> = [];
  for (const [key, values] of cellValues) {
    const [yi, xi] = key.split("|").map(Number);
    if (values.length === 0) continue;
    let agg: number;
    if (histfunc === "count") agg = values.length;
    else switch (histfunc) {
      case "sum": agg = values.reduce((a, b) => a + b, 0); break;
      case "avg": agg = values.reduce((a, b) => a + b, 0) / values.length; break;
      case "min": agg = Math.min(...values); break;
      case "max": agg = Math.max(...values); break;
    }
    out.push({ x: xCenters[xi!]!, y: yCenters[yi!]!, value: agg });
  }
  return { rows: out, xBins: xCenters, yBins: yCenters };
}

export function binEdges(min: number, max: number, count: number): number[] {
  if (count < 2 || min === max) return [min, max === min ? max + 1 : max];
  const step = (max - min) / count;
  const edges: number[] = [];
  for (let i = 0; i <= count; i++) edges.push(min + i * step);
  return edges;
}

export function binIndex(value: number, edges: number[]): number {
  if (value < edges[0] || value > edges[edges.length - 1]!) return -1;
  for (let i = 0; i < edges.length - 1; i++) {
    if (value >= edges[i]! && value < edges[i + 1]!) return i;
  }
  return edges.length - 2;
}
