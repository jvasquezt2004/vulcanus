/** --stabilize: steady shaky footage with vidstab's two-pass transforms.
 *
 *   ffmpef shaky.mp4 --stabilize
 *   ffmpef shaky.mp4 --stabilize --shakiness 8 --smoothing 20 --zoom 5
 *   ffmpef locked-off.mp4 --stabilize --tripod --crop black
 *
 * Pass one runs vidstabdetect (which tracks the camera motion into a temporary .trf file), pass
 * two runs vidstabtransform to apply it; audio passes through untouched. --shakiness (1-10,
 * default 5) says how violent the motion is, --accuracy (1-15, default 15, at least --shakiness)
 * how precisely the tracker looks, --smoothing (frames, default 15) how heavily the camera path
 * is low-pass filtered, and --zoom (percent, -100..100) a fixed zoom on top of vidstab's
 * automatic one. --crop black paints the frame borders black instead of keeping them, and
 * --tripod locks the shot to its first frame without smoothing (for locked-off cameras).
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CliError, filterPath, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

/** An integer option inside [min, max], with a default. */
function intOption(options: Options, name: string, min: number, max: number, fallback: number): number {
  const raw = options.optional(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new CliError(`--${name} needs a whole number between ${min} and ${max}, got ${JSON.stringify(raw)}`);
  }
  return value;
}

export const stabilize: Script = {
  name: "stabilize",
  description: "Stabilize shaky footage with vidstab (two-pass: track the camera motion, then apply it).",
  usage:
    "[--shakiness N 1-10, default 5] [--accuracy N 1-15, default 15, at least --shakiness] " +
    "[--smoothing N frames, default 15] [--zoom N percent, -100..100] [--crop keep|black] " +
    "[--tripod lock the shot to its first frame, unsmoothed]",
  async run(input: string, options: Options): Promise<string> {
    const info = await probe(input);
    if (!info.hasVideo) throw new CliError(`input has no video: ${input}`);

    const shakiness = intOption(options, "shakiness", 1, 10, 5);
    const accuracy = intOption(options, "accuracy", 1, 15, 15);
    if (accuracy < shakiness) {
      throw new CliError(`--accuracy ${accuracy} must be at least --shakiness ${shakiness}`);
    }
    const tripod = options.has("tripod");
    if (tripod && options.has("smoothing")) {
      throw new CliError("--tripod runs unsmoothed; drop --smoothing");
    }
    const smoothing = tripod ? 0 : intOption(options, "smoothing", 0, 1000, 15);
    const zoomRaw = options.optional("zoom");
    const zoom = zoomRaw === undefined ? 0 : Number(zoomRaw);
    if (!Number.isFinite(zoom) || zoom < -100 || zoom > 100) {
      throw new CliError(`--zoom needs a number between -100 and 100 percent, got ${JSON.stringify(zoomRaw)}`);
    }
    const crop = options.pick("crop", ["keep", "black"] as const, "keep");

    const output = outputPath(input, "stabilize", options);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ffmpef-stab-"));
    const transforms = path.join(dir, "transforms.trf");
    try {
      // Pass 1: track the camera motion into the transforms file.
      await runFfmpeg([
        "-i", input,
        "-vf", `vidstabdetect=shakiness=${shakiness}:accuracy=${accuracy}:tripod=${tripod ? 1 : 0}:result=${filterPath(transforms)}`,
        "-f", "null", "-",
      ]);
      // Pass 2: apply it. tripod=1 makes the transform relative=0:smoothing=0 (locked to frame 1).
      await runFfmpeg([
        "-i", input,
        "-vf", `vidstabtransform=input=${filterPath(transforms)}:smoothing=${smoothing}:crop=${crop}:zoom=${zoom}${tripod ? ":tripod=1" : ""}`,
        output,
      ]);
      return output;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
};
