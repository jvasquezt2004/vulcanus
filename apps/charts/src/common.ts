/** Shared tool scaffolding: spec skeleton, DejaVu style, dataset reading, output contract. */
import * as fs from "node:fs";
import { renderHtml } from "./render/html";
import { renderPng } from "./render/png";
import { outputs } from "./data";
import { readCsv } from "./csv";
import type { CsvDataset } from "./csv";

const DEFAULT_WIDTH = 900;
const DEFAULT_HEIGHT = 600;
const FONT = "DejaVu Sans";

export function baseConfig(): Record<string, unknown> {
  return {
    font: FONT,
    view: { stroke: null },
    axis: {
      labelFont: FONT,
      titleFont: FONT,
      gridColor: "#e5e5e5",
      domainColor: "#444444",
      tickColor: "#444444",
    },
    legend: {
      labelFont: FONT,
      titleFont: FONT,
      labelColor: "#1f2430",
      titleColor: "#1f2430",
    },
    title: { font: FONT, fontWeight: "bold", color: "#1f2430" },
    background: "white",
  };
}

/** Assemble a Vega-Lite spec skeleton. */
export function specSkeleton(partial: Record<string, unknown>): Record<string, unknown> {
  return {
    $schema: "https://vega.github.io/schema/vega-lite/v5.json",
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    config: baseConfig(),
    ...partial,
  };
}

export interface RenderResult {
  htmlPath: string;
  imagePath: string | null;
}

/** Write the HTML, and the PNG when requested. Returns the output contract. */
export async function renderChart(out: string, title: string, png: boolean, specObj: object): Promise<RenderResult> {
  const { png: pngPath, html: htmlPath } = outputs(out);
  const specJson = JSON.parse(JSON.stringify(specObj)) as Record<string, unknown>;
  specJson.title = title;
  const html = renderHtml(specJson);
  fs.writeFileSync(htmlPath, html, "utf8");
  let imagePath: string | null = null;
  if (png) {
    await renderPng(specJson, pngPath);
    imagePath = pngPath;
  }
  return { htmlPath, imagePath };
}

/** Read the dataset, failing early with the path we could not open. */
export function readDataset(datasetPath: string): CsvDataset {
  if (!fs.existsSync(datasetPath)) throw new Error(`Dataset not found: ${datasetPath}`);
  const dataset = readCsv(datasetPath);
  if (dataset.empty) throw new Error(`Dataset is empty: ${datasetPath}`);
  return dataset;
}

export function numericValues(dataset: CsvDataset, column: string): number[] {
  return dataset.rows.map((row) => (row[column] as number | null) ?? null).filter((v): v is number => v != null);
}

/** Vega-Lite color legend scale from plotly's named colormaps. Mirrors grids.py mapping. */
export const COLORMAP_SCALES: Record<string, string[]> = {
  viridis: [ "#440154", "#21918c", "#fde725" ],
  plasma: [ "#0d0887", "#cc4778", "#f0f921" ],
  magma: [ "#000004", "#b83289", "#fcfdbf" ],
  cividis: [ "#00224e", "#7d7c78", "#fee838" ],
  mako: [ "#0b0405", "#668dbb", "#fdeeca" ],
  inferno: [ "#000004", "#bc3754", "#fcffa4" ],
  magmawarm: [ "#000004", "#b83289", "#fcfdbf" ],
  viridis_r: [ "#fde725", "#21918c", "#440154" ],
  rocket: [ "#0c0407", "#aa4775", "#f9fdde" ],
  Turbo: [ "#30123b", "#4fe3cb", "#f9a03c" ],
  Teal: [ "#032f3e", "#26a197", "#f5fdb6" ],
  Warm: [ "#f60c01", "#fcc80a", "#c9ec28" ],
  RdBu: [ "#b40426", "#f7f7f7", "#313695" ],
  Blues: [ "#f7fbff", "#6baed6", "#08306b" ],
  Greys: [ "#ffffff", "#a6a6a6", "#252525" ],
  Greens: [ "#f7fcf5", "#74c476", "#00441b" ],
  Oranges: [ "#fff5eb", "#fd8d3c", "#7f2704" ],
  Purples: [ "#fcfbfd", "#b2abd2", "#3f007d" ],
  Reds: [ "#fff5f0", "#fb6a4a", "#67000d" ],
  Yellows: [ "#ffffcc", "#fed976", "#8a6d0d" ],
};

export function colormapScale(name: string): string[] {
  const key = name.toLowerCase();
  const scale = COLORMAP_SCALES[key] ?? COLORMAP_SCALES[Object.keys(COLORMAP_SCALES).find((k) => k.toLowerCase() === key) ?? ""];
  if (!scale) {
    throw new Error(`'${name}' is not a colormap; try e.g. 'viridis', 'magma', 'Blues' or 'RdBu'`);
  }
  return scale;
}

export { readCsv } from "./csv";
export type { CsvDataset } from "./csv";

/** Tooltips for the HTML view: one tooltip per column, x/y/size fields quantitative. */
export function tooltips(cols: Array<string | null | undefined>, opts: { quantitative?: string[] } = {}) {
  const quant = new Set(opts.quantitative ?? []);
  return cols
    .filter((c): c is string => c != null)
    .map((field) => ({ field, title: field, type: quant.has(field) ? "quantitative" : "nominal" }));
}

