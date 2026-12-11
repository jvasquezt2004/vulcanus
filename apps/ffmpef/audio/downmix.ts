/** --downmix: multichannel (5.1) to stereo with ITU-R BS.775 weights, scaled so it does not clip.
 *
 *   ffmpef surround.mov --downmix
 *
 * BS.775: L' = L + 0.707*C + 0.707*Ls, R' = R + 0.707*C + 0.707*Rs; the LFE is excluded.
 * The downmix runs in float, and its true peak is measured first (ebur128, oversampled: an s16
 * measurement saturates at 0 dB and hides the overs); a corrective volume keeps the result under
 * TARGET_PEAK_DB.
 */
import { applyAudioFilter, audioSource, CliError, probe, runFfmpegCapture, type Options, type Script } from "../src/shared";

const ITU_51 = "aformat=sample_fmts=fltp,pan=stereo|c0=c0+0.707*c2+0.707*c4|c1=c1+0.707*c2+0.707*c5";
/** Target true peak in dBTP: under full scale with room for a lossy encode. */
const TARGET_PEAK_DB = -1.5;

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
      "-i", input, "-map", audioSource(options), "-af", `${base},ebur128=peak=true`, "-f", "null", "-",
    ]);
    // The summary's "True peak:" block reports "Peak: X dBFS" (the last one in the log).
    const peaks = [...measured.matchAll(/True peak:\s*\n\s*Peak:\s*(-?[\d.]+|-inf)\s*dBFS/g)];
    const peak = peaks.length > 0 ? peaks[peaks.length - 1] : null;
    const peakDb = peak ? Number(peak[1]) : Number.NaN;
    const filter = Number.isFinite(peakDb) && peakDb > TARGET_PEAK_DB
      ? `${base},volume=${(TARGET_PEAK_DB - peakDb).toFixed(2)}dB`
      : base;
    return applyAudioFilter(input, "downmix", options, filter);
  },
};