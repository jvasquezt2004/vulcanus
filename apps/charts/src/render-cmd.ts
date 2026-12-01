/** render: render a Vega-Lite spec file to offline HTML (and PNG with --png).
 *
 * Replaces the Python port's `charts run script.py`. Local data.url files are inlined;
 * remote URLs are rejected with a clear error.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { CliCommand } from "vulcanus-kit";
import { renderHtml } from "./render/html";
import { renderPng } from "./render/png";
import { readCsv } from "./csv";
import { outputs } from "./data";

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function resolveDataSource(spec: Record<string, unknown>, specDir: string): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(spec)) as Record<string, unknown>;

  function inlineData(data: unknown): void {
    if (data == null || typeof data !== "object") return;
    if (Array.isArray(data)) {
      // data can be an array of data blocks (e.g. layers)
      for (const block of data) inlineData(block);
      return;
    }
    const block = data as Record<string, unknown>;
    const url = block.url;
    if (url != null && typeof url === "string") {
      if (URL_SCHEME.test(url)) {
        throw new Error(`data.url='${url}' is not a local file; remote URLs are rejected (no network in this environment)`);
      }
      const file = path.resolve(specDir, url);
      if (!fs.existsSync(file)) {
        throw new Error(`data.url='${url}' not found (looked for '${file}')`);
      }
      const dataset = readCsv(file);
      block.values = dataset.rows;
      delete block.url;
    }
    if (typeof block.values === "undefined" && block.url == null) {
      // no url — nothing to inline
    }
    if (Array.isArray(block.layers)) {
      for (const level of block.layers) inlineData(level);
    }
    if (block.layer && Array.isArray(block.layer)) {
      for (const layer of block.layer) inlineData(layer);
    }
    if (block.layers && Array.isArray(block.layers)) {
      for (const layer of block.layers) inlineData(layer);
    }
  }

  // spec-level data
  if (clone.data !== undefined) inlineData(clone.data);

  return clone;
}

export const renderCommand: CliCommand = {
  description: "Render a Vega-Lite spec file (offline HTML, plus PNG with --png): the Bun port's custom-plot path",
  run: async (argv: string[]) => {
    let specPath: string | null = null;
    let outPath: string | null = null;
    let png = false;
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i]!;
      if (arg === "--spec") specPath = argv[++i] ?? null;
      else if (arg.startsWith("--spec=")) specPath = arg.slice("--spec=".length);
      else if (arg === "--out") outPath = argv[++i] ?? null;
      else if (arg.startsWith("--out=")) outPath = arg.slice("--out=".length);
      else if (arg === "--png") png = true;
      else if (arg === "--no-png") png = false;
      else if (arg === "-h" || arg === "--help") {
        console.error("usage: charts render --spec FILE.vl.json [--out PATH] [--png]\n\nRender a Vega-Lite spec to a self-contained offline HTML file (and a PNG with --png). Local data.url files are inlined; remote URLs are rejected.");
        return 0;
      } else {
        console.error(`charts: render: unknown argument ${JSON.stringify(arg)}`);
        return 2;
      }
    }
    if (specPath == null) {
      console.error("charts: render: --spec FILE is required");
      return 2;
    }
    if (!fs.existsSync(specPath)) {
      console.error(`charts: render: spec not found: ${specPath}`);
      return 1;
    }

    let spec: Record<string, unknown>;
    try {
      spec = JSON.parse(fs.readFileSync(specPath, "utf8")) as Record<string, unknown>;
    } catch (error) {
      console.error(`charts: render: spec is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    if (spec == null || typeof spec !== "object" || Array.isArray(spec)) {
      console.error("charts: render: spec must be a JSON object");
      return 1;
    }

    const specDir = path.dirname(path.resolve(specPath));

    let inlined: Record<string, unknown>;
    try {
      inlined = resolveDataSource(spec, specDir);
    } catch (error) {
      console.error(`charts: render: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }

    // resolve spec title for the fallback title
    const fromTitle =
      (inlined.title as string | { text?: string } | undefined) ?? (specPath.replace(/\.json$/, "") ?? "chart");
    const titleText = typeof fromTitle === "string" ? fromTitle : fromTitle?.text ?? path.basename(specPath, path.extname(specPath));

    const { png: pngPath, html: htmlPath } = outputs(outPath ?? path.resolve(specDir, path.basename(specPath, path.extname(specPath))));
    const html = renderHtml(inlined);
    fs.writeFileSync(htmlPath, html, "utf8");
    let imagePath: string | null = null;
    if (png) {
      await renderPng(inlined, pngPath);
      imagePath = pngPath;
    }
    console.log(JSON.stringify({ html_path: htmlPath, image_path: imagePath }));
    return 0;
  },
};
