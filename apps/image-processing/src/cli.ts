/** The command line: the shared vulcanus-kit contract (list, catalog, <tool> --help, <tool> --flags; exit 0/1/2). */
import { runCli, type CliTool } from "vulcanus-kit";
import { removeBackground } from "./tools/remove-background.ts";

export const NAME = "image-processing";

export const TOOLS: CliTool<any, any>[] = [removeBackground];

/** The tools that load ONNX Runtime. */
export const MODEL_TOOLS = new Set(["remove_background"]);

export async function cliMain(argv: string[]): Promise<number> {
  return await runCli(NAME, TOOLS, {}, argv);
}
