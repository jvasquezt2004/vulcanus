/** --stereo-widen: widen the stereo image by boosting the side (L-R) component.
 *
 *   ffmpef band.wav --stereo-widen 0.5 -o wide.wav
 *
 * Mid/side remix: L' = M + k*S, R' = M - k*S with k = 1 + widen; mono sources are refused.
 */
import { applyAudioFilter, channelCount, CliError, probe, type Options, type Script } from "../src/shared";

export const stereoWiden: Script = {
  name: "stereo-widen",
  description: "Widen the stereo image by boosting the side component (mono sources are refused).",
  usage: "--stereo-widen <0-2> side boost, 0 keeps the image unchanged (default 0.5)",
  async run(input: string, options: Options): Promise<string> {
    const widen = options.range("stereo-widen", options.number("stereo-widen", 0.5), 0, 2);
    const info = await probe(input);
    if (!info.hasAudio) throw new CliError(`input has no audio: ${input}`);
    if (channelCount(info.layout) !== 2) {
      throw new CliError(`stereo-widen needs a stereo source, got ${info.layout ?? "an unknown layout"}`);
    }
    const k = 1 + widen;
    const hi = ((1 + k) / 2).toFixed(4);
    // widen >= 0 keeps k >= 1, so the cross term is subtractive (never emit "+-").
    const lo = (Math.abs(1 - k) / 2).toFixed(4);
    const filter = `pan=stereo|c0=${hi}*c0-${lo}*c1|c1=-${lo}*c0+${hi}*c1`;
    return applyAudioFilter(input, "stereo-widen", options, filter);
  },
};