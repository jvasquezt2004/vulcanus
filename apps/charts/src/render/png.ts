/** Headless PNG: compile the spec with vega-lite, evaluate it headlessly with vega, rasterize with resvg.
 *
 * Bundled DejaVu fonts (assets/fonts/) are passed to resvg so labels render identically
 * on minimal installs. No browser, no network.
 */
import * as path from "node:path";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import { parse, View } from "vega";
import { compile as compileVegaLite } from "vega-lite";
import { isVegaSpec } from "./html";

const here = path.dirname(fileURLToPath(import.meta.url));
// src/render/ in a checkout, dist/ in a build or release archive: assets/ sits at the package root.
const fontDir =
  [path.resolve(here, "..", "..", "assets", "fonts"), path.resolve(here, "..", "assets", "fonts")].find((dir) =>
    fs.existsSync(dir),
  ) ?? path.resolve(here, "..", "..", "assets", "fonts");

export interface PngOptions {
  backgroundColor?: string;
}

/** Compile a Vega-Lite spec (or take a Vega spec as it is) into the vega runtime. */
export function compileSpec(spec: object) {
  return parse((isVegaSpec(spec) ? spec : compileVegaLite(spec as never).spec) as never) as never;
}

/** Evaluate the spec and return the SVG string (headless SVGStringRenderer). */
export async function renderSvg(spec: object, options: PngOptions = {}): Promise<string> {
  const runtime = compileSpec(spec);
  const view = new View(runtime, { renderer: "svg" } as never) as never;
  (view as any).logLevel?.(0);
  await (view as any as { runAsync: () => Promise<unknown> }).runAsync();
  const svg = await (view as any as { toSVG: () => Promise<string> }).toSVG();
  if (!svg) throw new Error("Vega produced no SVG");
  return svg;
}

export async function renderPng(spec: object, outPath: string, options: PngOptions = {}): Promise<string> {
  const svg = await renderSvg(spec, options);
  const fontFiles = fs
    .readdirSync(fontDir)
    .filter((name) => name.endsWith(".ttf"))
    .map((name) => path.join(fontDir, name));
  const resvg = new Resvg(svg, {
    background: options.backgroundColor ? options.backgroundColor : "white",
    font: {
      fontFiles,
      defaultFontFamily: "DejaVu Sans",
      loadSystemFonts: false,
    },
    fitTo: { mode: "original" },
  });
  const png = resvg.render();
  fs.writeFileSync(outPath, png.asPng());
  return outPath;
}
