/** --voice: a voice chain.
 *
 * `ffmpef clip.wav --voice`            full chain: FFT denoise (tuned like --denoise) + high-pass + de-esser + compressor.
 * `ffmpef clip.wav --voice <level>`    high-pass + gentle compression only, at light|medium|strong.
 */
import { applyAudioFilter, CliError, type Options, type Script } from "../src/shared";
import { afftdnFilter, tuneDenoise } from "./denoise";

const LEVELS = {
  /** threshold is linear (acompressor's 0.000976-1 scale), lower compresses more. */
  light: { threshold: 0.16, ratio: 2, makeup: 1.2 },
  medium: { threshold: 0.1, ratio: 3, makeup: 1.4 },
  strong: { threshold: 0.06, ratio: 4.5, makeup: 1.6 },
} as const;

const LEVEL_NAMES = Object.keys(LEVELS) as (keyof typeof LEVELS)[];

const HIGHPASS = "highpass=f=90";
const COMPRESSOR = (threshold: number, ratio: number, makeup: number) =>
  `acompressor=threshold=${threshold}:ratio=${ratio}:attack=15:release=200:makeup=${makeup}`;

export const voice: Script = {
  name: "voice",
  description: "Clean up speech: denoise, de-ess and compress the voice.",
  usage:
    "bare --voice (no level): the full chain (denoise tuned to the recording + high-pass + de-esser + compressor); " +
    "--voice light|medium|strong: high-pass + compression only, at that strength (no denoise)",
  async run(input: string, options: Options): Promise<string> {
    // `--voice light` gives the level as the flag's value; a bare word or --level also works.
    // (`--voice` alone is a bare flag, so read the raw value instead of optional().)
    const raw = options.last("voice");
    const level = (typeof raw === "string" ? raw : options.positional() ?? options.optional("level"))?.toLowerCase();
    if (level === undefined) {
      const denoise = (await tuneDenoise(input, options, 12)) ?? { noise: "white" as const, floor: -45, nr: 10 };
      const filter = [
        afftdnFilter(denoise),
        HIGHPASS,
        "deesser=i=0.7:m=0.5",
        COMPRESSOR(0.1, 3, 1.4),
      ].join(",");
      return applyAudioFilter(input, "voice", options, filter);
    }
    if (!LEVEL_NAMES.includes(level as keyof typeof LEVELS)) {
      throw new CliError(
        `voice level must be one of ${LEVEL_NAMES.join(", ")}, got ${JSON.stringify(level)} ` +
          "(for the full chain with denoise, give --voice with no level)",
      );
    }
    const { threshold, ratio, makeup } = LEVELS[level as keyof typeof LEVELS];
    const filter = `${HIGHPASS},${COMPRESSOR(threshold, ratio, makeup)}`;
    return applyAudioFilter(input, "voice", options, filter);
  },
};