/** Offline self-contained HTML for a chart: compiled vega spec inlined alongside vega.
 *
 * No external scripts, no CDN, nothing fetched at render time: the whole <script> payload is
 * read from the installed vega package and inlined into one file, which the desktop board
 * renders on a network-blocked webview. The SVG rendered here and the SVG rendered on the
 * headless PNG path come from the exact same compiled spec, so they match.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import { compile as compileVegaLite } from "vega-lite";

const require = createRequire(import.meta.url);
const vegaMin = path.join(path.resolve(path.dirname(require.resolve("vega")), ".."), "build", "vega.min.js");

let cachedVega: string | null = null;
function vegaBundle(): string {
  if (!cachedVega) cachedVega = fs.readFileSync(vegaMin, "utf8");
  return cachedVega;
}

const escapeScript = (text: string) =>
  text.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");

/** A full Vega spec (the 3d scatter draws one directly), as opposed to the Vega-Lite the other charts use. */
export function isVegaSpec(spec: object): boolean {
  const schema = (spec as { $schema?: unknown }).$schema;
  return typeof schema === "string" && /\/schema\/vega\/v\d/.test(schema);
}

/** Compile a Vega-Lite spec (or take a Vega spec as it is) into the self-contained HTML document. */
export function renderHtml(spec: object): string {
  const compiled = isVegaSpec(spec) ? spec : compileVegaLite(spec as never).spec;
  const json = JSON.stringify(compiled);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>chart</title>
<style>html,body{margin:0;padding:0;background:#fff;color:#1f2430;font-family:"DejaVu Sans",Arial,sans-serif}#vis{width:100%;min-height:400px}</style>
</head>
<body>
<div id="vis"></div>
<script>${escapeScript(vegaBundle())}</script>
<script>
(async function () {
  var spec = ${escapeScript(json)};
  var runtime = vega.parse(spec);
  var view = new vega.View(runtime, { container: "#vis", renderer: "svg" });
  try { await view.runAsync(); } catch (error) { console.error(error); }
})();
</script>
</body>
</html>`;
}
