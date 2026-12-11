/** --broll: cut away to B-roll clips over a main clip, then come back -- A's timeline unchanged.
 *
 *   ffmpef talk.mp4 --broll --insert product.mp4 --at 12 --duration 4
 *   ffmpef talk.mp4 --broll --insert shot1.mp4 --at 12 --end 16 --insert shot2.mp4 --at 40 --from 2
 *   ffmpef talk.mp4 --broll --insert demo.mp4 --at 30 --duration 8 --audio mix
 *
 * Each --insert overlays its clip over the window [at, end); the main clip's length never changes.
 * An insert shorter than its window lets the main clip show through afterwards. --audio a (default)
 * keeps the main clip's audio, b swaps in the insert's audio for the window, mix layers both.
 */
import * as fs from "node:fs";
import { CliError, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

/** Default window length when neither --duration nor --end is given. */
const DEFAULT_DURATION = 5;

/** One --insert group: the file, the window on the main timeline, and where to start in the file. */
interface Insertion {
  file: string;
  at: number;
  end: number;
  from: number;
}

/** The value of `--name V` (or `--name=V`) inside one --insert group. */
function flagValue(group: string[], name: string): string | undefined {
  for (let i = 0; i < group.length; i++) {
    const token = group[i]!;
    if (token.startsWith(`--${name}=`)) return token.slice(name.length + 3);
    if (token === `--${name}`) {
      const value = group[i + 1];
      if (value === undefined || value.startsWith("--")) throw new CliError(`--${name} needs a value`);
      return value;
    }
  }
  return undefined;
}

function numberFlag(group: string[], name: string, fallback?: number): number | undefined {
  const raw = flagValue(group, name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new CliError(`--${name} needs a number, got ${JSON.stringify(raw)}`);
  return value;
}

/** Split the raw tokens at each --insert and read that group's --at/--duration/--end/--from. */
function parseInsertions(argv: string[]): Insertion[] {
  const groups: string[][] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--insert") {
      const file = argv[i + 1];
      if (file === undefined || file.startsWith("--")) throw new CliError("--insert needs a file");
      groups.push([file]);
      i += 1;
    } else if (token.startsWith("--insert=")) {
      groups.push([token.slice("--insert=".length)]);
    } else if (groups.length > 0) {
      groups.at(-1)!.push(token); // everything after an --insert (flags and their values) belongs to it
    }
  }
  if (groups.length === 0) throw new CliError("missing --insert FILE (one or more)");
  return groups.map((group, index) => {
    const label = `insert #${index + 1}`;
    const [file, ...rest] = group;
    const at = numberFlag(rest, "at");
    if (at === undefined) throw new CliError(`${label}: missing --at SECONDS`);
    if (at < 0) throw new CliError(`${label}: --at must not be negative`);
    const duration = numberFlag(rest, "duration");
    const end = numberFlag(rest, "end");
    if (duration !== undefined && end !== undefined) {
      throw new CliError(`${label}: --duration and --end are mutually exclusive`);
    }
    if (duration !== undefined && duration <= 0) throw new CliError(`${label}: --duration must be positive`);
    const from = numberFlag(rest, "from", 0)!;
    if (from < 0) throw new CliError(`${label}: --from must not be negative`);
    const windowEnd = end ?? at + (duration ?? DEFAULT_DURATION);
    if (end !== undefined && end <= at) throw new CliError(`${label}: --end must be after --at`);
    return { file: file!, at, end: windowEnd, from };
  });
}

export const broll: Script = {
  name: "broll",
  description: "Cut away to B-roll clips over the main clip, then come back; the main timeline is unchanged.",
  usage: "--insert FILE --at SECONDS [--duration SECONDS | --end SECONDS] [--from SECONDS] (repeatable; --duration defaults to 5); --audio a|b|mix (default a: keep the main audio, b: the insert's audio for the window, mix: both)",
  async run(input: string, options: Options, argv: string[]): Promise<string> {
    const inserts = parseInsertions(argv);
    const audio = options.pick("audio", ["a", "b", "mix"] as const, "a");
    const main = await probe(input);
    if (!main.hasVideo) throw new CliError(`input has no video: ${input}`);
    if (main.width === undefined || main.height === undefined) {
      throw new CliError(`could not read the frame size of ${input}`);
    }
    if (audio !== "a" && !main.hasAudio) throw new CliError(`--audio ${audio} needs the input to have audio: ${input}`);
    for (const ins of inserts) {
      if (!fs.existsSync(ins.file)) throw new CliError(`insert file not found: ${ins.file}`);
      const info = await probe(ins.file);
      if (!info.hasVideo) throw new CliError(`insert has no video: ${ins.file}`);
      if (audio !== "a" && !info.hasAudio) throw new CliError(`--audio ${audio} needs the insert to have audio: ${ins.file}`);
    }

    const { width, height } = main;
    const filters: string[] = [];
    const args = ["-i", input];
    inserts.forEach((ins, index) => {
      const stream = index + 1;
      args.push("-ss", String(ins.from), "-i", ins.file);
      // Scale the insert to the main frame (letterboxed, never stretched), reset its timestamps
      // and shift them to the window start so overlay matches frames by time (and an insert that
      // ends early lets the main clip show through, per eof_action=pass).
      filters.push(
        `[${stream}:v]setpts=PTS-STARTPTS+${ins.at}/TB,scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
          `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1[b${index}]`,
      );
    });

    // Stack the overlays, each confined to its window; the main clip shows through elsewhere
    // (and after a short insert ends).
    let label = "0:v";
    inserts.forEach((ins, index) => {
      const out = index === inserts.length - 1 ? "vout" : `v${index}`;
      filters.push(`[${label}][b${index}]overlay=eof_action=pass:enable='between(t,${ins.at},${ins.end})'[${out}]`);
      label = out;
    });

    let audioArgs: string[] = ["-map", "0:a?"];
    if (audio !== "a") {
      const parts: string[] = [];
      // Mute the main audio inside each window (mode b), or keep it (mode mix).
      let chain = "[0:a]";
      inserts.forEach((ins, index) => {
        if (audio === "b") {
          const out = index === inserts.length - 1 ? "amuted" : `am${index}`;
          parts.push(`${chain}volume=0:enable='between(t,${ins.at},${ins.end})'[${out}]`);
          chain = `[${out}]`;
        }
        const ms = Math.round(ins.at * 1000);
        parts.push(
          `[${index + 1}:a]atrim=duration=${ins.end - ins.at},asetpts=PTS-STARTPTS,adelay=${ms}:all=1[ba${index}]`,
        );
      });
      const inputs = inserts.map((_ins, index) => `[ba${index}]`).join("");
      parts.push(`${chain}${inputs}amix=inputs=${inserts.length + 1}:normalize=0:duration=first[aout]`);
      filters.push(...parts);
      audioArgs = ["-map", "[aout]"];
    }

    const output = outputPath(input, "broll", options);
    await runFfmpeg([...args, "-filter_complex", filters.join(";"), "-map", "[vout]", ...audioArgs, output]);
    return output;
  },
};