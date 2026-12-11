/** The CLI contract: `ffmpef <file> --<script> [options]`, `ffmpef list`, `ffmpef --help`.
 *
 * Exit codes: 0 success, 1 script failure, 2 invalid arguments. The output path goes to stdout,
 * diagnostics to stderr.
 */
import * as fs from "node:fs";
import { CliError, normalizeInput, parseOptions, releaseStandIn, type Script } from "./shared";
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
import { concat } from "../concat/concat";
import { fade } from "../fade/fade";
import { contactSheet, frames } from "../inspect/frames";
import { probeScript } from "../inspect/probe";

export const SCRIPTS: Script[] = [background, broll, caption, channel, checkInterlace, color, concat, contactSheet, convert, crop, cut, deinterlace, denoise, downmix, eq, exportMedia, extract, fade, fit, frames, grid, loop, loudness, music, probeScript, redact, replace, reverse, stabilize, stereoWiden, tempo, track, voice];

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
  console.log("One script's help: `ffmpef --<script> --help` (or `ffmpef help <script>`).");
  console.log("Generator scripts marked (no input file) start with their flag: `ffmpef --background [options]`.");
  console.log("Exit codes: 0 success, 1 execution failure, 2 invalid arguments.");
}

/** One script's help: its description, how to call it and its options. */
function printScriptHelp(script: Script): void {
  const call =
    script.input === false ? `ffmpef --${script.name} [options]`
    : script.input === "optional" ? `ffmpef [file] --${script.name} [options]`
    : `ffmpef <file> --${script.name} [options]`;
  console.log(`Usage: ${call}`);
  console.log(`\n${script.description}`);
  if (script.usage) console.log(`\nOptions: ${script.usage}`);
  console.log("\nCommon options: --out PATH (default <name>_<script><ext> next to the input).");
  console.log("Exit codes: 0 success, 1 execution failure, 2 invalid arguments.");
}

/** The script a help request names: `help deinterlace`, `list --deinterlace`, `--deinterlace --help`. */
function helpTarget(argv: string[]): Script | undefined {
  for (const token of argv) {
    const script = scriptForToken(token.startsWith("--") ? token : `--${token}`);
    if (script) return script;
  }
  return undefined;
}

export async function cliMain(argv: string[] = process.argv.slice(2)): Promise<number> {
  const helpWord = argv[0] === "help" || argv[0] === "list";
  if (argv.length === 0 || helpWord || argv.includes("--help") || argv.includes("-h")) {
    const target = helpTarget(argv.filter((token) => token !== "--help" && token !== "-h").slice(helpWord ? 1 : 0));
    if (target) printScriptHelp(target);
    else printList();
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
  // Audio in a layout the encoders reject (5.1(side), unlabelled 6/8 channels) is relabelled
  // once up front, so every script (and every later step of a chain) can re-encode it.
  let standIn: string | undefined;
  if (input !== undefined && script.normalizeAudio !== false) {
    try {
      standIn = await normalizeInput(input);
    } catch (error) {
      console.error(`ffmpef: could not normalise the audio layout of ${input}; continuing with the original (${error instanceof Error ? error.message.split("\n")[0] : String(error)})`);
    }
  }
  const mention = (text: string) => (standIn === undefined ? text : text.split(standIn).join(input!));
  try {
    const output = await script.run(standIn ?? input ?? "", options, argv);
    if (output !== "") console.log(output); // report-only scripts (e.g. --measure-only) print their own result
    return 0;
  } catch (error) {
    if (error instanceof CliError) {
      console.error(`ffmpef: ${mention(error.message)}`);
      return 2;
    }
    console.error(`ffmpef: ${script.name} failed: ${mention(error instanceof Error ? error.message : String(error))}`);
    return 1;
  } finally {
    if (standIn !== undefined) releaseStandIn(standIn);
  }
}
