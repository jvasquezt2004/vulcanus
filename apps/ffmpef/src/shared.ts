/** Shared plumbing for every ffmpef script: the bundled ffmpeg binary, option parsing and running ffmpeg.
 *
 * Call format: `ffmpef <file> --<script> [options]`. Scripts live in the feature folders
 * (audio/, color/, ...) and receive the input path plus parsed Options; they return the output path.
 * Exit codes: 0 success, 1 execution failure, 2 invalid arguments (CliError).
 */
import ffmpegPath from "ffmpeg-static";
import * as path from "node:path";

/** Bad arguments and bad input: the CLI turns these into exit code 2. */
export class CliError extends Error {}

export function ffmpegBinary(): string {
  if (!ffmpegPath) {
    throw new CliError(`no bundled ffmpeg binary for this platform (${process.platform}-${process.arch})`);
  }
  return ffmpegPath;
}

/** Run the bundled ffmpeg and return its stderr; on failure throw with the last lines. */
export async function runFfmpegCapture(args: string[]): Promise<string> {
  const proc = Bun.spawn([ffmpegBinary(), "-hide_banner", "-nostdin", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  if (code !== 0) {
    const tail = stderr.trim().split("\n").slice(-6).join("\n");
    throw new Error(`ffmpeg exited with code ${code}:\n${tail}`);
  }
  return stderr;
}

/** Run the bundled ffmpeg with -y (overwrite); on failure throw with the last lines of its stderr. */
export async function runFfmpeg(args: string[]): Promise<void> {
  await runFfmpegCapture(["-y", ...args]);
}

/** A short flag like `-o` (letters/digits, not a negative number). */
const SHORT_FLAG = /^-[a-zA-Z][a-zA-Z0-9]*$/;

/** Options from `--key value`, `--flag`, `-k value` and `-k` tokens; bare words become positionals.
 *  A flag may repeat (`--eq a --eq b`); values accumulate in order. */
export function parseOptions(argv: string[]): Options {
  const options = new Options();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    let key: string;
    if (token.startsWith("--")) {
      key = token.slice(2);
    } else if (SHORT_FLAG.test(token)) {
      key = token.slice(1);
    } else {
      options.positionals.push(token);
      continue;
    }
    const next = argv[i + 1];
    // A value is any token that is not another flag: never swallow `--x` or `-o` as a bare flag's value.
    if (next !== undefined && !next.startsWith("--") && !SHORT_FLAG.test(next)) {
      pushFlag(options, key, next);
      i += 1;
    } else {
      pushFlag(options, key, true);
    }
  }
  return options;
}

function pushFlag(options: Options, key: string, value: string | true): void {
  const values = options.flags.get(key);
  if (values) values.push(value);
  else options.flags.set(key, [value]);
}

export class Options {
  readonly flags = new Map<string, (string | true)[]>();
  readonly positionals: string[] = [];

  has(name: string): boolean {
    return this.flags.has(name);
  }

  /** Every value of a repeated flag, in order (bare flags count as one empty occurrence). */
  values(name: string): (string | true)[] {
    return this.flags.get(name) ?? [];
  }

  /** The string values of a repeated flag, in order; bare occurrences are skipped. */
  all(name: string): string[] {
    return this.values(name).filter((value): value is string => typeof value === "string");
  }

  /** The last raw value of a flag (a string, or true for a bare flag). */
  last(name: string): string | true | undefined {
    const values = this.flags.get(name);
    return values ? values[values.length - 1] : undefined;
  }

  /** Value of --name when it is not a bare flag; throws when the flag is there but valueless. */
  optional(name: string): string | undefined {
    if (!this.flags.has(name)) return undefined;
    const value = this.last(name);
    if (typeof value !== "string") throw new CliError(`--${name} needs a value`);
    return value;
  }

  string(name: string, fallback?: string): string {
    const value = this.optional(name);
    if (value === undefined) {
      if (fallback !== undefined) return fallback;
      throw new CliError(`missing required --${name}`);
    }
    return value;
  }

  number(name: string, fallback: number): number {
    const raw = this.optional(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new CliError(`--${name} needs a number, got ${JSON.stringify(raw)}`);
    return value;
  }

  pick<T extends string>(name: string, allowed: readonly T[], fallback: T): T {
    const value = this.string(name, fallback);
    if (!(allowed as readonly string[]).includes(value)) {
      throw new CliError(`--${name} must be one of ${allowed.join(", ")}, got ${JSON.stringify(value)}`);
    }
    return value as T;
  }

  range(name: string, value: number, min: number, max: number): number {
    if (value < min || value > max) {
      throw new CliError(`--${name} must be between ${min} and ${max}, got ${value}`);
    }
    return value;
  }

  /** A bare word after the script name (e.g. the level in `--voice light`). */
  positional(index = 0): string | undefined {
    return this.positionals[index];
  }
}

/** Output path: --out when given, otherwise `<stem>_<script><ext>` next to the input. */
export function outputPath(input: string, script: string, options: Options): string {
  const override = options.optional("out") ?? options.optional("o");
  if (override) return override;
  const parsed = path.parse(input);
  return path.join(parsed.dir, `${parsed.name}_${script}${parsed.ext}`);
}

/** Escape a path (or any value) for use inside an ffmpeg filter argument. */
export function filterPath(file: string): string {
  return file.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'").replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

/** The input's audio stream reference for -map / filtergraphs: `0:a`, or `0:a:N` with --audio-stream. */
export function audioSource(options: Options): string {
  const requested = options.optional("audio-stream");
  if (requested === undefined) return "0:a";
  const index = Number(requested);
  if (!Number.isInteger(index) || index < 0) {
    throw new CliError(`--audio-stream needs a zero-based stream number, got ${JSON.stringify(requested)}`);
  }
  return `0:a:${index}`;
}

/** Channel count from a probe layout token ("stereo", "mono", "2 channels", "5.1", ...). */
export function channelCount(layout: string | undefined): number | undefined {
  if (!layout) return undefined;
  if (/mono/i.test(layout)) return 1;
  if (/stereo/i.test(layout)) return 2;
  const channels = /^(\d+(?:\.\d+)?)\s+channels?$/i.exec(layout);
  if (channels) return Math.round(Number(channels[1]));
  if (/^5\.1/.test(layout)) return 6;
  if (/^7\.1/.test(layout)) return 8;
  return undefined;
}

const AUDIO_ONLY_EXTS = new Set([".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".aiff", ".aif"]);

/** True when the extension cannot hold a video stream (so video must not be mapped). */
export function isAudioOnlyExt(file: string): boolean {
  return AUDIO_ONLY_EXTS.has(path.extname(file).toLowerCase());
}

/** --sample-rate when given, otherwise the input's own rate. */
export function sampleRateFor(options: Options, info: Probe): number | undefined {
  const requested = options.optional("sample-rate");
  if (requested === undefined) return info.sampleRate;
  const rate = Number(requested);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new CliError(`--sample-rate needs a positive number, got ${JSON.stringify(requested)}`);
  }
  return rate;
}

/** Apply one audio filter chain to the input (dropping any video) and return the output path. */
export async function applyAudioFilter(input: string, script: string, options: Options, filter: string): Promise<string> {
  const output = outputPath(input, script, options);
  await runFfmpeg(["-i", input, "-map", audioSource(options), "-vn", "-af", filter, output]);
  return output;
}

/** What `ffmpeg -i FILE` reports about a file (no ffprobe needed). */
export interface Probe {
  duration?: number;
  hasAudio: boolean;
  hasVideo: boolean;
  /** Number of audio streams. */
  audioStreams: number;
  /** Frame size of the first video stream, e.g. 1920. */
  width?: number;
  height?: number;
  /** Frame rate of the first video stream in Hz, e.g. 25. */
  fps?: number;
  /** Pixel format of the first video stream, e.g. "yuv420p10le". */
  pixFmt?: string;
  /** Channel layout of the first audio stream, e.g. "mono", "stereo", "5.1". */
  layout?: string;
  /** Sample rate of the first audio stream in Hz. */
  sampleRate?: number;
}

export async function probe(file: string): Promise<Probe> {
  const proc = Bun.spawn([ffmpegBinary(), "-hide_banner", "-i", file], { stdout: "pipe", stderr: "pipe" });
  const text = await new Response(proc.stderr).text();
  await proc.exited;
  const duration = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(text);
  const audio = /Stream #\d+:\d+[^\n]*: Audio: ([^\n]*)/.exec(text);
  const video = /Stream #\d+:\d+[^\n]*: Video: ([^\n]*)/.exec(text);
  // The resolution follows the pixel format after a comma; anchoring on it skips the codec's
  // fourcc tag (e.g. "avc1 / 0x31637661"), which would otherwise match first. \b also covers
  // lines where a comma (not a space) follows the dimensions, e.g. ProRes and PNG streams.
  const dims = video ? /,\s*(\d{1,5})x(\d{1,5})\b/.exec(video[1]!) : null;
  // The rate follows the dimensions as "25 fps" (or "25 tbr" for variable-rate sources).
  const rate = video ? /(\d+(?:\.\d+)?)\s+(?:fps|tbr)\b/.exec(video[1]!) : null;
  const pixFmt = video ? /\b((?:yuv|rgb|gbr|nv12|nv21|p010|p016|ayuv|ya8|abgr|bgra|x2bgr|xbrg|monow|monob|gray)[a-z0-9]*)\b/.exec(video[1]!) : null;
  let layout: string | undefined;
  let sampleRate: number | undefined;
  if (audio) {
    const fields = audio[1]!.split(",").map((field) => field.trim());
    const rate = fields.findIndex((field) => /Hz$/.test(field));
    layout = rate >= 0 && rate + 1 < fields.length ? fields[rate + 1] : undefined;
    const hz = rate >= 0 ? /(\d+(?:\.\d+)?)\s*Hz/.exec(fields[rate]!) : null;
    sampleRate = hz ? Math.round(Number(hz[1])) : undefined;
  }
  return {
    duration: duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : undefined,
    hasAudio: audio !== null,
    hasVideo: /: Video: /.test(text),
    width: dims ? Number(dims[1]) : undefined,
    height: dims ? Number(dims[2]) : undefined,
    fps: rate ? Number(rate[1]) : undefined,
    pixFmt: pixFmt ? pixFmt[1] : undefined,
    audioStreams: (text.match(/: Audio: /g) ?? []).length,
    layout,
    sampleRate,
  };
}

/** What every script in a feature folder exports. */
export interface Script {
  /** Invoked as --<name>. */
  name: string;
  /** Other flag names that select this script (e.g. --eq-file for the eq script). */
  triggers?: string[];
  /** One sentence for `ffmpef list`. */
  description: string;
  /** Whether the script needs an input file (default true). False means it generates from
   *  options alone: `ffmpef --<name> [options]` with no file argument. "optional" accepts both
   *  forms: a leading file is the input, otherwise bare words in the options are. */
  input?: boolean | "optional";
  /** Extra option help, shown under the description. */
  usage?: string;
  /** Process the input (empty string for scripts with `input: false`) and return the output path.
   *  `argv` is the raw option tokens (for scripts that correlate repeated flags, like --broll).
   *  Throw CliError for bad arguments. */
  run(input: string, options: Options, argv: string[]): Promise<string>;
}