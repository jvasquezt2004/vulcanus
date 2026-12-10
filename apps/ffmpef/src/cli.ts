/** The CLI contract: `ffmpef <file> --<script> [options]`, `ffmpef list`, `ffmpef --help`.
 *
 * Exit codes: 0 success, 1 script failure, 2 invalid arguments. The output path goes to stdout,
 * diagnostics to stderr.
 */
import * as fs from "node:fs";
import { CliError, parseOptions, type Script } from "./shared";
import { channel } from "../audio/channel";
import { denoise } from "../audio/denoise";
import { downmix } from "../audio/downmix";
import { eq } from "../audio/eq";
import { extract } from "../audio/extract";
import { music } from "../audio/music";
import { replace } from "../audio/replace";
import { stereoWiden } from "../audio/stereo_widen";
import { tempo } from "../audio/tempo";
import { track } from "../audio/track";
import { voice } from "../audio/voice";

export const SCRIPTS: Script[] = [channel, denoise, downmix, eq, extract, music, replace, stereoWiden, tempo, track, voice];

function printList(): void {
  console.log("Usage: ffmpef <file> --<script> [options]");
  console.log("\nScripts:");
  for (const script of SCRIPTS) {
    console.log(`  --${script.name}  ${script.description}`);
    if (script.usage) console.log(`      ${script.usage}`);
  }
  console.log("\nCommon options: --out PATH (write the result there instead of <name>_<script><ext>).");
  console.log("Exit codes: 0 success, 1 execution failure, 2 invalid arguments.");
}

export async function cliMain(argv: string[] = process.argv.slice(2)): Promise<number> {
  if (argv.length === 0 || argv[0] === "list" || argv[0] === "--help" || argv[0] === "-h") {
    printList();
    return 0;
  }
  const [input, ...rest] = argv as [string, ...string[]];
  // The first flag that names a script (or one of its trigger flags) selects it; shared
  // options like --audio-stream may come before it. Everything after the file is options.
  let script: Script | undefined;
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (!token.startsWith("--")) continue;
    const key = token.slice(2).split("=")[0]!;
    const match = SCRIPTS.find((candidate) => candidate.name === key || candidate.triggers?.includes(key));
    if (match) {
      script = match;
      break;
    }
  }
  if (!script) {
    const firstFlag = rest.find((token) => token.startsWith("--"));
    if (firstFlag) {
      console.error(`ffmpef: unknown script --${JSON.stringify(firstFlag.slice(2).split("=")[0])}. Run \`ffmpef list\` to see the scripts.`);
    } else {
      console.error("ffmpef: expected --<script> after the file. Run `ffmpef list` to see the scripts.");
    }
    return 2;
  }
  if (!fs.existsSync(input)) {
    console.error(`ffmpef: input file not found: ${input}`);
    return 2;
  }
  let options;
  try {
    options = parseOptions(rest);
  } catch (error) {
    console.error(`ffmpef: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  try {
    const output = await script.run(input, options);
    console.log(output);
    return 0;
  } catch (error) {
    if (error instanceof CliError) {
      console.error(`ffmpef: ${error.message}`);
      return 2;
    }
    console.error(`ffmpef: ${script.name} failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}