/** The CLI contract: `ffmpef <file> --<script> [options]`, `ffmpef list`, `ffmpef --help`.
 *
 * Exit codes: 0 success, 1 script failure, 2 invalid arguments. The output path goes to stdout,
 * diagnostics to stderr.
 */
import * as fs from "node:fs";
import { CliError, parseOptions, type Script } from "./shared";
import { channel } from "../audio/channel";
import { denoise } from "../denoise/denoise";
import { downmix } from "../audio/downmix";
import { eq } from "../audio/eq";
import { exportMedia } from "../export/export";
import { extract } from "../audio/extract";
import { fit } from "../fit/fit";
import { grid } from "../grid/grid";
import { loop } from "../loop/loop";
import { loudness } from "../loudness/loudness";
import { redact } from "../redact/redact";
import { reverse } from "../reverse/reverse";
import { stabilize } from "../stabilize/stabilize";
import { music } from "../audio/music";
import { replace } from "../audio/replace";
import { stereoWiden } from "../audio/stereo_widen";
import { tempo } from "../audio/tempo";
import { background } from "../background/background";
import { broll } from "../broll/broll";
import { caption } from "../caption/caption";
import { checkInterlace } from "../deinterlace/check_interlace";
import { deinterlace } from "../deinterlace/deinterlace";
import { color } from "../color/color";
import { convert } from "../convert/convert";
import { crop } from "../crop/crop";
import { cut } from "../cut/cut";
import { track } from "../audio/track";
import { voice } from "../audio/voice";

export const SCRIPTS: Script[] = [background, broll, caption, channel, checkInterlace, color, convert, crop, cut, deinterlace, denoise, downmix, eq, exportMedia, extract, fit, grid, loop, loudness, music, redact, replace, reverse, stabilize, stereoWiden, tempo, track, voice];

/** The script a `--<name>` token selects (by name or trigger flag), if any. */
function scriptForToken(token: string): Script | undefined {
  if (!token.startsWith("--")) return undefined;
  const key = token.slice(2).split("=")[0]!;
  return SCRIPTS.find((candidate) => candidate.name === key || candidate.triggers?.includes(key));
}

function printList(): void {
  console.log("Usage: ffmpef <file> --<script> [options]");
  console.log("\nScripts:");
  for (const script of SCRIPTS) {
    const marker = script.input === false ? "  (no input file)" : script.input === "optional" ? "  (input optional)" : "";
    console.log(`  --${script.name}  ${script.description}${marker}`);
    if (script.usage) console.log(`      ${script.usage}`);
  }
  console.log("\nCommon options: --out PATH (write the result there instead of <name>_<script><ext>).");
  console.log("Generator scripts marked (no input file) start with their flag: `ffmpef --background [options]`.");
  console.log("Exit codes: 0 success, 1 execution failure, 2 invalid arguments.");
}

export async function cliMain(argv: string[] = process.argv.slice(2)): Promise<number> {
  if (argv.length === 0 || argv[0] === "list" || argv[0] === "--help" || argv[0] === "-h") {
    printList();
    return 0;
  }
  // A generator (or optional-input) script may start the command directly: `ffmpef --background ...`.
  const head = scriptForToken(argv[0]!);
  if (head && head.input !== true) {
    return runScript(head, undefined, argv);
  }
  const [input, ...rest] = argv as [string, ...string[]];
  // The first flag that names a script (or one of its trigger flags) selects it; shared
  // options like --audio-stream may come before it. Everything after the file is options.
  let script: Script | undefined;
  for (let i = 0; i < rest.length; i++) {
    const match = scriptForToken(rest[i]!);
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
  if (script.input === false) {
    console.error(`ffmpef: --${script.name} takes no input file; run \`ffmpef --${script.name} [options]\`.`);
    return 2;
  }
  return runScript(script, input, rest);
}

/** Parse options and run one script; the input file is checked when the script needs one. */
async function runScript(script: Script, input: string | undefined, argv: string[]): Promise<number> {
  if (input !== undefined && !fs.existsSync(input)) {
    console.error(`ffmpef: input file not found: ${input}`);
    return 2;
  }
  let options;
  try {
    options = parseOptions(argv);
  } catch (error) {
    console.error(`ffmpef: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  try {
    const output = await script.run(input ?? "", options, argv);
    if (output !== "") console.log(output); // report-only scripts (e.g. --measure-only) print their own result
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