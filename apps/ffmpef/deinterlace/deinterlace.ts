/** --deinterlace: deinterlace footage over one encode.
 *
 *   ffmpef old_tape.mov --deinterlace                          yadif bob (doubles the frame rate)
 *   ffmpef broadcast.mxf --deinterlace --mode field --parity tff   keep the top field (half height)
 *   ffmpef mixed.mov --deinterlace --only-interlaced           pass progressive sources through untouched
 *
 * --mode bob (the default) turns every field into a frame with yadif (25i becomes 50p); --parity tff|bff
 * assumes the field order (auto by default). --mode field keeps a single field, which halves
 * the height — it needs --parity so the field to keep is explicit. --only-interlaced runs the
 * idet detection first and stream-copies the input when it finds no interlacing.
 */
import { CliError, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";
import { detectInterlace } from "./detect";

export const deinterlace: Script = {
  name: "deinterlace",
  description: "Deinterlace footage (yadif bob by default, or keep one field); --only-interlaced passes progressive sources through.",
  usage:
    "--mode bob|field (default bob, doubles the frame rate; field keeps one field at half height); " +
    "--parity tff|bff (required with --mode field, assumed for bob, auto by default); " +
    "--only-interlaced stream-copies the input when idet finds no interlacing",
  async run(input: string, options: Options): Promise<string> {
    const info = await probe(input);
    if (!info.hasVideo) throw new CliError(`input has no video: ${input}`);

    const mode = options.pick("mode", ["bob", "field"] as const, "bob");
    const parity = options.optional("parity");
    if (parity !== undefined && parity !== "tff" && parity !== "bff") {
      throw new CliError(`--parity must be tff or bff, got ${JSON.stringify(parity)}`);
    }
    if (mode === "field" && parity === undefined) {
      throw new CliError("--mode field needs --parity tff or --parity bff (which field to keep)");
    }

    const output = outputPath(input, "deinterlace", options);

    if (options.has("only-interlaced")) {
      const detected = await detectInterlace(input);
      if (detected.verdict === "progressive") {
        // Nothing to fix: copy the streams through untouched.
        await runFfmpeg(["-i", input, "-map", "0:v?", "-map", "0:a?", "-c", "copy", output]);
        return output;
      }
    }

    // Field mode keeps one field (the top field of TFF footage is the even rows); bob mode
    // turns each field into a full frame with yadif (send_field: the frame rate doubles).
    const filter =
      mode === "field"
        ? `crop=iw:ih/2:0:${parity === "tff" ? 0 : 1}`
        : `yadif=mode=send_field:parity=${parity ?? "auto"}`;
    await runFfmpeg([
      "-i", input,
      "-filter_complex", `[0:v]${filter}[vout]`,
      "-map", "[vout]", "-map", "0:a?",
      "-c:v", "libx264", "-crf", "16",
      output,
    ]);
    return output;
  },
};