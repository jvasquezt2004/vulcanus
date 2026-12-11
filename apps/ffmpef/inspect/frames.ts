/** --frames and --contact-sheet: look at a clip without a player.
 *
 *   ffmpef clip.mp4 --frames                          6 frames spread over the clip, into clip_frames/
 *   ffmpef clip.mp4 --frames --at 1.5,0:42,1:03.2     frames at those times
 *   ffmpef clip.mp4 --frames --every 10 --width 640   one every 10 s, 640 px wide
 *   ffmpef clip.mp4 --contact-sheet                   one image: 4x3 frames with their timecodes
 *   ffmpef clip.mp4 --contact-sheet --cols 5 --rows 4 --width 2400 -o sheet.jpg
 *
 * Frames are what a player shows: rotation tags applied, HDR (PQ/HLG) tone-mapped to SDR,
 * interlaced pictures deinterlaced. --frames prints one path per line; --contact-sheet prints
 * the sheet's path.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CliError, drawtextText, filterPath, originalPath, runFfmpeg, type Options, type Script } from "../src/shared";
import { findFontFile } from "../caption/fonts";
import { inspect, type MediaInfo } from "./probe";

/** A time like `12`, `1.5`, `1:30` or `1:02:03.5`, in seconds. */
export function parseClock(raw: string, flag: string): number {
  const value = raw.trim();
  if (!/^\d+(?:\.\d+)?(?::\d+(?:\.\d+)?)*$/.test(value)) {
    throw new CliError(`--${flag} needs times like 12, 1:30 or 1:02:03.5, got ${JSON.stringify(raw)}`);
  }
  return value.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

/** `83.4` -> `1:23.4` (or `1:02:03` past an hour). */
export function clockLabel(seconds: number): string {
  const whole = Math.floor(seconds);
  const tenths = Math.floor((seconds - whole) * 10);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const mmss = `${h > 0 ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s).padStart(2, "0")}`;
  return tenths > 0 ? `${mmss}.${tenths}` : mmss;
}

/** The filters that make a frame look as a player shows it (rotation is applied by ffmpeg). */
function viewChain(info: MediaInfo): string[] {
  const video = info.video.find((stream) => !stream.attached_pic);
  const chain: string[] = [];
  if (video?.field_order === "tff" || video?.field_order === "bff") chain.push("yadif");
  if (video?.hdr !== null && video?.hdr !== undefined) {
    chain.push(
      "zscale=transfer=linear:npl=1000,format=gbrpf32le,zscale=primaries=bt709:transfer=bt709:matrix=bt709:range=pc," +
        "tonemap=tonemap=hable:desat=0,zscale=transfer=bt709",
    );
  }
  return chain;
}

/** Evenly spread times (cell centres) over a duration. */
function spread(duration: number, count: number): number[] {
  return Array.from({ length: count }, (_unused, i) => ((i + 0.5) * duration) / count);
}

/** Grab one frame at `time` into `file`, through `filters`. */
async function grab(input: string, time: number, filters: string[], file: string, quality: string[]): Promise<void> {
  const vf = filters.length > 0 ? ["-vf", filters.join(",")] : [];
  // -ss before -i seeks fast and, since the frame is decoded, lands on the exact time.
  await runFfmpeg(["-ss", time.toFixed(3), "-i", input, "-map", "0:V:0", ...vf, "-frames:v", "1", ...quality, file]);
}

function videoOf(input: string): { info: MediaInfo; duration: number } {
  const info = inspect(input);
  if (!info.video.some((stream) => !stream.attached_pic)) throw new CliError(`input has no video: ${input}`);
  if (info.duration === undefined || info.duration <= 0) throw new CliError(`cannot read the duration of ${input}`);
  return { info, duration: info.duration };
}

function positiveInt(options: Options, name: string, fallback: number, max: number): number {
  const value = options.number(name, fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new CliError(`--${name} must be a whole number from 1 to ${max}, got ${JSON.stringify(options.last(name))}`);
  }
  return value;
}

export const frames: Script = {
  name: "frames",
  description: "Save still frames of a video (evenly spread, at given times, or every N seconds) as images, as a player shows them (rotation, HDR tone-mapped, deinterlaced).",
  normalizeAudio: false,
  usage:
    "[--count N, default 6] | [--at T1,T2,...] | [--every SECONDS]; [--width PX, default the source width up to 1280] " +
    "[--format jpg|png, default jpg]; -o DIR (default <name>_frames/); prints one path per line",
  async run(input: string, options: Options): Promise<string> {
    const { info, duration } = videoOf(input);
    const modes = ["at", "every", "count"].filter((flag) => options.has(flag));
    if (modes.length > 1) throw new CliError("--at, --every and --count are alternatives; pass one of them");
    let times: number[];
    if (options.has("at")) {
      times = options.string("at").split(",").filter((part) => part.trim() !== "").map((part) => parseClock(part, "at"));
      const late = times.find((time) => time >= duration);
      if (late !== undefined) throw new CliError(`--at ${clockLabel(late)} is past the end (${clockLabel(duration)})`);
    } else if (options.has("every")) {
      const every = options.number("every", 0);
      if (!(every > 0)) throw new CliError(`--every needs a positive number of seconds, got ${JSON.stringify(options.last("every"))}`);
      times = [];
      for (let t = 0; t < duration && times.length < 1000; t += every) times.push(t);
    } else {
      times = spread(duration, positiveInt(options, "count", 6, 500));
    }
    if (times.length === 0) throw new CliError("no frame times to grab");

    const format = options.pick("format", ["jpg", "png"] as const, "jpg");
    const source = info.video.find((stream) => !stream.attached_pic)!;
    const width = options.has("width") ? positiveInt(options, "width", 1280, 8192) : Math.min(source.display_width ?? 1280, 1280);
    const filters = [...viewChain(info), `scale=${width}:-2:flags=lanczos`];

    const parsed = path.parse(originalPath(input));
    const dir = options.optional("out") ?? options.optional("o") ?? path.join(parsed.dir, `${parsed.name}_frames`);
    fs.mkdirSync(dir, { recursive: true });
    const quality = format === "jpg" ? ["-q:v", "3"] : [];
    const written: string[] = [];
    for (const time of times) {
      const file = path.join(dir, `${parsed.name}_${clockLabel(time).replace(/:/g, "-")}.${format}`);
      await grab(input, time, filters, file, quality);
      written.push(file);
    }
    return written.join("\n");
  },
};

export const contactSheet: Script = {
  name: "contact-sheet",
  description: "Make one image of a video's frames in a cols x rows grid, each with its timecode, to see a whole clip at a glance.",
  normalizeAudio: false,
  usage: "[--cols N, default 4] [--rows N, default 3] [--width PX of the whole sheet, default 1920] [-o OUT.jpg|.png] (default <name>_contact.jpg)",
  async run(input: string, options: Options): Promise<string> {
    const { info, duration } = videoOf(input);
    const cols = positiveInt(options, "cols", 4, 20);
    const rows = positiveInt(options, "rows", 3, 20);
    const sheetWidth = positiveInt(options, "width", 1920, 16384);
    const padding = 4;
    const cellWidth = Math.max(16, Math.floor((sheetWidth - padding * (cols + 1)) / cols / 2) * 2);
    const fontFile = findFontFile();
    const fontSize = Math.max(10, Math.round(cellWidth * 0.06));

    const parsed = path.parse(originalPath(input));
    const output = options.optional("out") ?? options.optional("o") ?? path.join(parsed.dir, `${parsed.name}_contact.jpg`);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ffmpef-sheet-"));
    try {
      const times = spread(duration, cols * rows);
      for (let i = 0; i < times.length; i++) {
        const filters = [...viewChain(info), `scale=${cellWidth}:-2:flags=lanczos`];
        if (fontFile !== undefined) {
          filters.push(
            `drawtext=fontfile=${filterPath(fontFile)}:expansion=none:text='${drawtextText(clockLabel(times[i]!))}':fontsize=${fontSize}` +
              `:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=${Math.max(2, Math.round(fontSize / 4))}:x=6:y=h-th-6`,
          );
        }
        await grab(input, times[i]!, filters, path.join(tmp, `cell_${String(i).padStart(4, "0")}.png`), []);
      }
      const quality = /\.jpe?g$/i.test(output) ? ["-q:v", "3"] : [];
      await runFfmpeg([
        "-framerate", "1", "-i", path.join(tmp, "cell_%04d.png"),
        "-vf", `tile=${cols}x${rows}:padding=${padding}:margin=${padding}:color=black`,
        "-frames:v", "1", ...quality, output,
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    return output;
  },
};
