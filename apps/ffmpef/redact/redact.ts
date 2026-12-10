/** --redact: blur, pixelate or delogo a pixel rectangle over the entire clip.
 *
 *   ffmpef interview.mp4 --redact --x 820 --y 140 --width 240 --height 240
 *   ffmpef dashcam.mp4 --redact --x 0 --y 900 --width 400 --height 120 --mode pixelate --block-size 16
 *   ffmpef branded.mp4 --redact --x 40 --y 20 --width 180 --height 60 --mode delogo
 *
 * The rectangle runs over every frame. --mode blur (default) boxblurs the region (--radius,
 * default 16), pixelate downscales it to --block-size blocks and scales back up with nearest
 * neighbours, and delogo interpolates the region from its edges in one filter pass. Odd
 * width/height round down to even, like --crop; audio passes through untouched.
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

export const redact: Script = {
  name: "redact",
  description: "Blur, pixelate or delogo a pixel rectangle over the entire clip.",
  usage:
    "--x <n> --y <n> --width <n> --height <n> (short forms --w/--h; the rect must fit the frame, odd sizes round " +
    "down to even) [--mode blur|pixelate|delogo, default blur] [--radius <n> blur radius, default 16] " +
    "[--block-size <n> pixelate block size, default 16]",
  async run(input: string, options: Options): Promise<string> {
    const width = options.optional("width") ?? options.optional("w");
    const height = options.optional("height") ?? options.optional("h");
    if (width === undefined || height === undefined) {
      throw new CliError("--redact needs --width and --height");
    }
    const w = Number(width);
    const h = Number(height);
    if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
      throw new CliError(`--width and --height need positive whole numbers of pixels, got ${JSON.stringify([width, height])}`);
    }
    const mode = options.pick("mode", ["blur", "pixelate", "delogo"] as const, "blur");

    const info = await probe(input);
    if (!info.hasVideo || info.width === undefined || info.height === undefined) {
      throw new CliError(`input has no video: ${input}`);
    }
    // Round down to even so the region works with planar formats, like --crop.
    const rectWidth = Math.floor(w / 2) * 2;
    const rectHeight = Math.floor(h / 2) * 2;
    if (rectWidth < 2 || rectHeight < 2) {
      throw new CliError(`--width/--height must be at least 2 pixels after rounding to even, got ${w}x${h}`);
    }
    const x = intOption(options, "x") ?? 0;
    const y = intOption(options, "y") ?? 0;
    if (x + rectWidth > info.width || y + rectHeight > info.height) {
      throw new CliError(
        `redact rectangle ${rectWidth}x${rectHeight} at (${x},${y}) does not fit the ${info.width}x${info.height} input`,
      );
    }

    const output = outputPath(input, "redact", options);
    let filter: string;
    if (mode === "delogo") {
      // delogo interpolates the rectangle from its edges; it works on the whole frame.
      filter = `[0:v]delogo=x=${x}:y=${y}:w=${rectWidth}:h=${rectHeight}[vout]`;
    } else {
      const radius = intOption(options, "radius") ?? 16;
      const blockSize = intOption(options, "block-size") ?? 16;
      if (mode === "blur" && radius < 1) throw new CliError(`--radius needs a whole number of at least 1 pixel, got ${radius}`);
      if (mode === "pixelate" && blockSize < 1) throw new CliError(`--block-size needs a whole number of at least 1 pixel, got ${blockSize}`);
      // boxblur refuses a radius larger than half a plane's smaller side, and chroma planes are
      // half-sized in the common 4:2:0 formats, so both radii are clamped to the region.
      const region =
        mode === "blur"
          ? `boxblur=luma_radius=${Math.min(radius, Math.floor(Math.min(rectWidth, rectHeight) / 2))}` +
            `:chroma_radius=${Math.min(Math.floor(radius / 2), Math.floor(Math.min(rectWidth, rectHeight) / 4))}`
          : // Pixelate: squash the region to one pixel per block, then blow it back up with hard
            // edges (nearest neighbour), so every block is a single flat colour.
            `scale=${Math.max(1, Math.round(rectWidth / blockSize))}:${Math.max(1, Math.round(rectHeight / blockSize))},` +
            `scale=${rectWidth}:${rectHeight}:flags=neighbor`;
      // Cut the rectangle out, redact it, and lay it back over the original frame.
      filter =
        `[0:v]split=2[base][fg];` +
        `[fg]crop=${rectWidth}:${rectHeight}:${x}:${y},${region}[red];` +
        `[base][red]overlay=${x}:${y}[vout]`;
    }

    await runFfmpeg(["-i", input, "-filter_complex", filter, "-map", "[vout]", "-map", "0:a?", output]);
    return output;
  },
};
