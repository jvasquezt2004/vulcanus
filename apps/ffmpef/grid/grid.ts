/** --grid: composite several clips into one cols x rows wall of takes, angles or A/B renders.
 *
 *   ffmpef take1.mp4 take2.mp4 take3.mp4 take4.mp4 --grid --cols 2 --rows 2
 *   ffmpef a.mp4 b.mp4 c.mp4 d.mp4 --grid --cols 2 --rows 2 --label none -o compare.mp4
 *   ffmpef cam1.mp4 cam2.mp4 --grid --cols 2 --rows 1 --audio-from 0 --pad
 *
 * The first file is the input; every other bare file joins it, in order. The grid runs as long as
 * the shortest clip and is silent unless --audio-from picks one clip's audio. Each tile is the
 * first clip's frame size (rounded to even): clips are letterboxed into it (never cropped or
 * stretched) on --fill colour. --cols/--rows derive the missing one from the clip count; when the
 * grid has more cells than clips, --pad fills the leftovers with --fill colour tiles. --label
 * none (default), name (each tile's file stem) or any text stamps every tile.
 */
import * as fs from "node:fs";
import { CliError, drawtextText, filterPath, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";
import { findFontFile } from "../caption/fonts";

/** Round down to a positive even number (xstack/yuv420p want even frame sizes). */
function toEven(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

/** A positive whole number option, e.g. --cols 4. */
function intOption(options: Options, name: string): number | undefined {
  const raw = options.optional(name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new CliError(`--${name} needs a positive whole number, got ${JSON.stringify(raw)}`);
  }
  return value;
}

/** Average glyph advance as a share of the font size (a conservative figure for sans fonts). */
const GLYPH_WIDTH = 0.62;
/** Smallest readable label size, in pixels. */
const MIN_LABEL_SIZE = 10;

/** Fit a label into a cell: the font size shrinks with the text so it never runs past the cell's
 *  right edge, and text too long even at MIN_LABEL_SIZE is cut with an ellipsis. */
export function fitLabel(text: string, cellWidth: number, cellHeight: number): { text: string; fontSize: number; border: number } {
  const preferred = Math.max(14, Math.round(cellHeight * 0.08));
  const room = (size: number) => cellWidth - 16 - 2 * Math.max(2, Math.round(size / 4));
  const chars = Math.max(1, [...text].length);
  let fontSize = Math.min(preferred, Math.floor(room(preferred) / (chars * GLYPH_WIDTH)));
  let fitted = text;
  if (fontSize < MIN_LABEL_SIZE) {
    fontSize = Math.min(preferred, MIN_LABEL_SIZE);
    const keep = Math.max(1, Math.floor(room(fontSize) / (fontSize * GLYPH_WIDTH)) - 1);
    fitted = [...text].slice(0, keep).join("") + "…";
  }
  return { text: fitted, fontSize, border: Math.max(2, Math.round(fontSize / 4)) };
}

export const grid: Script = {
  name: "grid",
  description:
    "Composite several clips into one cols x rows wall; the first file is the input, every other bare file joins it.",
  usage:
    "ffmpef A.mp4 B.mp4 [more files] --grid [--cols N] [--rows N] (one derives the other, default 2 columns) " +
    "[--pad fills empty cells] [--fill COLOR, default black] [--label none|name|TEXT] [--audio-from N]",
  async run(input: string, options: Options): Promise<string> {
    const files = [input, ...options.positionals];
    for (const file of files) {
      if (!fs.existsSync(file)) throw new CliError(`input file not found: ${file}`);
    }

    const infos = [];
    for (const file of files) {
      const info = await probe(file);
      if (!info.hasVideo) throw new CliError(`input has no video: ${file}`);
      infos.push(info);
    }
    const first = infos[0]!;
    if (first.width === undefined || first.height === undefined) {
      throw new CliError(`could not read the frame size of ${files[0]}`);
    }
    // Every tile gets the first clip's frame size, so a wall of mixed takes stays aligned.
    const cellWidth = toEven(first.width);
    const cellHeight = toEven(first.height);

    let columns = intOption(options, "cols");
    let rowCount = intOption(options, "rows");
    if (columns === undefined && rowCount === undefined) {
      columns = 2; // a wall defaults to two columns
      rowCount = Math.ceil(files.length / columns);
    } else if (columns === undefined) {
      columns = Math.ceil(files.length / rowCount!);
    } else if (rowCount === undefined) {
      rowCount = Math.ceil(files.length / columns);
    }
    const cells = columns * rowCount!;
    if (cells < files.length) {
      throw new CliError(`--cols ${columns} x --rows ${rowCount} gives ${cells} cells for ${files.length} clips`);
    }
    if (cells > files.length && !options.has("pad")) {
      throw new CliError(`${files.length} clips leave ${cells - files.length} empty cells; pass --pad to fill them`);
    }

    let audioFrom: number | undefined;
    const requested = options.optional("audio-from");
    if (requested !== undefined) {
      audioFrom = Number(requested);
      if (!Number.isInteger(audioFrom) || audioFrom < 0 || audioFrom >= files.length) {
        throw new CliError(`--audio-from needs a clip index between 0 and ${files.length - 1}, got ${JSON.stringify(requested)}`);
      }
    }

    const label = options.optional("label") ?? "none";
    let fontFile: string | undefined;
    if (label !== "none") {
      fontFile = findFontFile();
      if (fontFile === undefined) {
        throw new CliError("--label needs a font file, but none was found on this system");
      }
    }

    const fill = options.optional("fill") ?? "black";
    // The wall runs as long as the shortest clip; tiles share the first clip's frame rate.
    const durations = infos.map((info) => info.duration).filter((d): d is number => d !== undefined);
    const minDuration = durations.length > 0 ? Math.min(...durations) : undefined;
    const fps = infos.find((info) => info.fps !== undefined)?.fps ?? 30;

    const args: string[] = [];
    const filters: string[] = [];
    for (const file of files) args.push("-i", file);
    const tiles: string[] = [];
    for (let i = 0; i < files.length; i++) {
      // Letterbox each clip into the cell (fit, never crop), reset its timestamps, trim it to the
      // wall length and normalise the frame rate so xstack pairs frames up.
      let chain = `[${i}:v]setpts=PTS-STARTPTS`;
      if (minDuration !== undefined) chain += `,trim=duration=${minDuration}`;
      chain +=
        `,fps=${fps},scale=${cellWidth}:${cellHeight}:force_original_aspect_ratio=decrease:flags=lanczos,` +
        `pad=${cellWidth}:${cellHeight}:(ow-iw)/2:(oh-ih)/2:color=${fill},setsar=1,format=yuv420p`;
      if (label !== "none") {
        const name = label === "name" ? files[i]!.split("/").pop()!.replace(/\.[^.]*$/, "") : label;
        const { text, fontSize, border } = fitLabel(name, cellWidth, cellHeight);
        chain +=
          `,drawtext=fontfile=${filterPath(fontFile!)}:expansion=none:text='${drawtextText(text)}':fontsize=${fontSize}` +
          `:fontcolor=white:box=1:boxcolor=black@0.5:boxborderw=${border}` +
          `:x=8:y=h-th-8`;
      }
      tiles.push(`${chain}[t${i}]`);
    }
    // --pad: solid --fill tiles for the cells beyond the clip list.
    for (let i = files.length; i < cells; i++) {
      args.push(
        "-f", "lavfi", "-i",
        `color=c=${fill}:s=${cellWidth}x${cellHeight}:d=${minDuration ?? 1}:r=${fps}`,
      );
      tiles.push(`[${i}:v]setsar=1,format=yuv420p[t${i}]`);
    }

    const layout = Array.from({ length: cells }, (_, i) => `${(i % columns) * cellWidth}_${Math.floor(i / columns) * cellHeight}`).join("|");
    filters.push(tiles.join(";"));
    filters.push(`${tiles.map((_t, i) => `[t${i}]`).join("")}xstack=inputs=${cells}:layout=${layout}[vout]`);

    const output = outputPath(input, "grid", options);
    args.push("-filter_complex", filters.join(";"), "-map", "[vout]");
    if (audioFrom !== undefined) {
      args.push("-map", `${audioFrom}:a?`, "-shortest");
    }
    args.push(output);
    await runFfmpeg(args);
    return output;
  },
};
