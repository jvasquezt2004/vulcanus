/** CLI entry: same contract as the Python charts CLI (list / catalog / <tool> --help / <tool> --flags). */
import { runCli } from "vulcanus-kit";
import { scatterTool } from "./tools/scatter";
import { bubbleTool } from "./tools/bubble";
import { lineTool } from "./tools/line";
import { barTool } from "./tools/bar";
import { pieTool } from "./tools/pie";
import { contourTool } from "./tools/contour";
import { heatmapTool } from "./tools/heatmap";
import { imshowTool } from "./tools/imshow";
import { ternaryTool } from "./tools/ternary";
import { logTool } from "./tools/log";
import { errorBarTool } from "./tools/error_bar";
import { boxTool } from "./tools/box";
import { histogramTool } from "./tools/histogram";
import { distplotTool } from "./tools/distplot";
import { hist2dTool } from "./tools/hist2d";
import { renderCommand } from "./render-cmd";

export const NAME = "charts";

export const TOOLS = [
  scatterTool,
  bubbleTool,
  lineTool,
  barTool,
  pieTool,
  contourTool,
  heatmapTool,
  imshowTool,
  ternaryTool,
  logTool,
  errorBarTool,
  boxTool,
  histogramTool,
  distplotTool,
  hist2dTool,
];

export const COMMANDS = { render: renderCommand };

export async function cliMain(argv: string[] = process.argv.slice(2)): Promise<number> {
  return await runCli(NAME, TOOLS as never, COMMANDS, argv);
}
