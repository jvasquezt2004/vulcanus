/** --downmix: multichannel (5.1) to stereo with ITU-R BS.775 weights, scaled so it does not clip.
 *
 *   ffmpef surround.mov --downmix
 *
 * BS.775: L' = L + 0.707*C + 0.707*Ls, R' = R + 0.707*C + 0.707*Rs; the LFE is excluded.
 * The downmixed peak is measured first; a corrective volume keeps the result under full scale.
 */
import { applyAudioFilter, audioSource, CliError, probe, runFfmpegCapture, type Options, type Script } from "../src/shared";

const ITU_51 = "pan=stereo|c0=c0+0.707*c2+0.707*c4|c1=c1+0.707*c2+0.707*c5";
/** Target peak in dB (0.977 linear) — just under full scale. */
const TARGET_PEAK_DB = -0.2;

export const downmix: Script = {
  name: "downmix",
  description: "Downmix 5.1 (or any multichannel) audio to stereo with ITU-R BS.775 weights, scaled not to clip.",
  async run(input: string, options: Options): Promise<string> {
    const info = await probe(input);
    if (!info.hasAudio) throw new CliError(`input has no audio: ${input}`);
    const layout = info.layout ?? "";
    if (!/^5\.1/.test(layout)) {
      // pan has no silent default downmix, and the ITU weights are defined for 5.1 only.
      throw new CliError(`downmix supports 5.1 sources, got ${layout || "an unknown layout"}`);
    }
    const base = ITU_51;
    const measured = await runFfmpegCapture([
      "-i", input, "-map", audioSource(options), "-af", `${base},volumedetect`, "-f", "null", "-",
    ]);
    const peak = /max_volume:\s*(-?[\d.]+)\s*dB/.exec(measured);
    const peakDb = peak ? Number(peak[1]) : Number.NaN;
    const filter = Number.isFinite(peakDb) && peakDb > TARGET_PEAK_DB
      ? `${base},volume=${(TARGET_PEAK_DB - peakDb).toFixed(2)}dB`
      : base;
    return applyAudioFilter(input, "downmix", options, filter);
  },
};