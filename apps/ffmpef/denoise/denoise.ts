/** --denoise: reduce noise/grain — hqdn3d for video, the FFT denoiser for audio files.
 *
 *   ffmpef noisy_lowlight.mp4 --denoise                       hqdn3d defaults (4:3:6:4.5)
 *   ffmpef grainy_scan.mov --denoise --strength high          stronger (8:6:12:9)
 *   ffmpef source.mp4 --denoise --luma-spatial 6 --chroma-spatial 4 --luma-temporal 8 --chroma-temporal 6
 *   ffmpef noisy.wav --denoise                                audio files: the FFT denoiser, self-tuned
 *   ffmpef noisy.wav --denoise --noise vinyl --floor -40      ...or with the noise model pinned
 *
 * hqdn3d takes four strengths (luma/chroma, spatial/temporal); hqdn3d derives the chroma and
 * temporal values from luma_spatial (chroma_spatial = 3/4 of it, luma_temporal = 1.5x,
 * chroma_temporal follows), so --strength only needs the luma anchor: low=2, medium=4 (the
 * filter default), high=8. Explicit --luma-spatial/--chroma-spatial/--luma-temporal/--chroma-
 * temporal flags override individual values (0 disables a component). Audio-only inputs run
 * the existing FFT denoiser (afftdn) unchanged; its --nr/--floor/--noise options do not apply
 * to video.
 */
import { CliError, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";
import { denoise as audioDenoise } from "../audio/denoise";

/** --strength presets, as the hqdn3d luma_spatial anchor (the other three derive from it). */
const STRENGTHS: Record<string, number> = { low: 2, medium: 4, high: 8 };

/** The explicit hqdn3d strength flags and their filter parameter names. */
const STRENGTH_FLAGS = [
  ["luma-spatial", "luma_spatial"],
  ["chroma-spatial", "chroma_spatial"],
  ["luma-temporal", "luma_tmp"],
  ["chroma-temporal", "chroma_tmp"],
] as const;

/** A non-negative hqdn3d strength from a flag. */
function strength(options: Options, flag: string): number | undefined {
  if (!options.has(flag)) return undefined;
  const value = options.number(flag, 0);
  if (!Number.isFinite(value) || value < 0) {
    throw new CliError(`--${flag} needs a non-negative number, got ${JSON.stringify(options.last(flag))}`);
  }
  return options.range(flag, value, 0, 100);
}

export const denoise: Script = {
  name: "denoise",
  description: "Reduce noise or grain: hqdn3d for video (--strength or explicit luma/chroma spatial+temporal strengths), the FFT denoiser for audio files.",
  usage:
    "video: [--strength low|medium|high] and/or [--luma-spatial N] [--chroma-spatial N] [--luma-temporal N] [--chroma-temporal N] " +
    "(hqdn3d; defaults 4:3:6:4.5, unspecified values derive from the strength; 0 disables a component); " +
    "audio files: --nr <dB> (0.01-97, default 20); --noise white|vinyl|shellac|custom and --floor <dB> (-80..-20) pin the noise model, " +
    "which is otherwise tuned on the recording's quietest stretch",
  async run(input: string, options: Options, argv: string[]): Promise<string> {
    const info = await probe(input);
    if (!info.hasVideo) {
      // Audio-only input: the FFT denoiser (existing --denoise behavior for audio files).
      const videoFlags = [...STRENGTH_FLAGS.map(([flag]) => flag), "strength"];
      for (const flag of videoFlags) {
        if (options.has(flag)) throw new CliError(`--${flag} is a video (hqdn3d) option; ${input} has no video`);
      }
      return audioDenoise.run(input, options, argv);
    }

    const output = outputPath(input, "denoise", options);
    for (const flag of ["nr", "floor", "noise"]) {
      if (options.has(flag)) {
        throw new CliError(`--${flag} is an audio (FFT denoiser) option; for video use --strength or the hqdn3d strengths`);
      }
    }
    const strengthName = options.optional("strength");
    if (strengthName !== undefined && !(strengthName in STRENGTHS)) {
      throw new CliError(`--strength must be one of ${Object.keys(STRENGTHS).join(", ")}, got ${JSON.stringify(strengthName)}`);
    }
    const explicit = new Map(STRENGTH_FLAGS.map(([flag, param]) => [param, strength(options, flag)]));
    if (strengthName !== undefined && explicit.get("luma_spatial") !== undefined) {
      throw new CliError("--strength and --luma-spatial both set the luma anchor; pass one of them");
    }

    // Explicit flags win; the --strength anchor fills in luma_spatial when not given explicitly.
    // Unspecified parameters are left to hqdn3d, which derives them from luma_spatial.
    const parts: string[] = [];
    for (const [, param] of STRENGTH_FLAGS) {
      const value = explicit.get(param);
      if (value !== undefined) parts.push(`${param}=${value}`);
    }
    if (strengthName !== undefined) parts.unshift(`luma_spatial=${STRENGTHS[strengthName]}`);

    await runFfmpeg([
      "-i", input,
      "-filter_complex", `[0:v]hqdn3d${parts.length > 0 ? `=${parts.join(":")}` : ""}[vout]`,
      "-map", "[vout]", "-map", "0:a?",
      "-c:v", "libx264", "-crf", "16",
      output,
    ]);
    return output;
  },
};