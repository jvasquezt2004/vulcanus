/** --crop: crop a video to an exact pixel rectangle over one encode.
 *
 *   ffmpef input.mp4 --crop --x 100 --y 0 --width 1080 --height 1920
 *   ffmpef input.mp4 --crop --x 0 --y 140 --width 1920 --height 800 -o cropped.mp4
 *   ffmpef input.mp4 --crop --width 1080 --height 1080          centred
 *
 * --x/--y default to the centre of the frame; the rectangle must fit inside the input. Odd
 * width/height round down to even (and x/y to chroma-aligned values) so the crop works with
 * every common pixel format. Audio is passed through untouched.
 */
import { CliError, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

/** A required non-negative integer option (--x, --y). */
function intOption(options: Options, name: string): number | undefined {
  const raw = options.optional(name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new CliError(`--${name} needs a non-negative whole number of pixels, got ${JSON.stringify(raw)}`);
  }
  return value;
}

export const crop: Script = {
  name: "crop",
  description: "Crop to an exact pixel rectangle; --x/--y place it, or omit them to crop --width x --height centred.",
  usage:
    "--width <n> --height <n> [--x <n>] [--y <n>] (short forms --w/--h; x/y default to the centre, " +
    "odd sizes round down to even so the result stays compatible with yuv420p)",
  async run(input: string, options: Options): Promise<string> {
    const width = options.optional("width") ?? options.optional("w");
    const height = options.optional("height") ?? options.optional("h");
    if (width === undefined || height === undefined) {
      throw new CliError("--crop needs --width and --height");
    }
    const w = Number(width);
    const h = Number(height);
    if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
      throw new CliError(`--width and --height need positive whole numbers of pixels, got ${JSON.stringify([width, height])}`);
    }

    const info = await probe(input);
    if (!info.hasVideo || info.width === undefined || info.height === undefined) {
      throw new CliError(`input has no video: ${input}`);
    }
    const frameWidth = info.width;
    const frameHeight = info.height;

    // Round down to even so the output works with planar formats (yuv420p and friends).
    const cropWidth = Math.floor(w / 2) * 2;
    const cropHeight = Math.floor(h / 2) * 2;
    if (cropWidth < 2 || cropHeight < 2) {
      throw new CliError(`--width/--height must be at least 2 pixels after rounding to even, got ${w}x${h}`);
    }
    if (cropWidth > frameWidth || cropHeight > frameHeight) {
      throw new CliError(`crop rectangle ${cropWidth}x${cropHeight} does not fit the ${frameWidth}x${frameHeight} input`);
    }

    let x = intOption(options, "x") ?? Math.floor((frameWidth - cropWidth) / 2);
    let y = intOption(options, "y") ?? Math.floor((frameHeight - cropHeight) / 2);
    // Keep the origin chroma-aligned (crop offsets land on even pixels for planar formats).
    x -= x % 2;
    y -= y % 2;
    if (x + cropWidth > frameWidth) {
      throw new CliError(`--x ${x} is outside the ${frameWidth}-wide input (x + width must be <= ${frameWidth})`);
    }
    if (y + cropHeight > frameHeight) {
      throw new CliError(`--y ${y} is outside the ${frameHeight}-tall input (y + height must be <= ${frameHeight})`);
    }

    const output = outputPath(input, "crop", options);
    await runFfmpeg([
      "-i", input,
      "-filter_complex", `[0:v]crop=${cropWidth}:${cropHeight}:${x}:${y}[vout]`,
      "-map", "[vout]", "-map", "0:a?",
      "-c:v", "libx264", "-crf", "16",
      output,
    ]);
    return output;
  },
};