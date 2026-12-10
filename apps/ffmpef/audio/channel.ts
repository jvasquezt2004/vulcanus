/** --channel: isolate one channel of a multichannel recording (mic 3 of a room rig), optionally resampled.
 *
 *   ffmpef room.wav --channel 2 --sample-rate 48000 -o mic3.wav
 */
import { applyAudioFilter, channelCount, CliError, probe, sampleRateFor, type Options, type Script } from "../src/shared";

export const channel: Script = {
  name: "channel",
  description: "Isolate one channel of a multichannel recording (zero-based), optionally resampled.",
  usage: "--channel N the channel to keep; --sample-rate <Hz> resample (default: the input's rate)",
  async run(input: string, options: Options): Promise<string> {
    const raw = options.last("channel");
    const index = typeof raw === "string" ? Number(raw) : NaN;
    if (!Number.isInteger(index) || index < 0) {
      throw new CliError(`--channel needs a zero-based channel number, got ${JSON.stringify(raw === undefined ? "" : String(raw))}`);
    }
    const info = await probe(input);
    if (!info.hasAudio) throw new CliError(`input has no audio: ${input}`);
    const channels = channelCount(info.layout);
    if (channels === undefined || index >= channels) {
      throw new CliError(`--channel ${index} does not exist in a ${info.layout ?? "unknown"} source`);
    }
    const rate = sampleRateFor(options, info);
    const filters = [`pan=mono|c0=c${index}`];
    if (rate !== undefined) filters.push(`aresample=${rate}`);
    return applyAudioFilter(input, "channel", options, filters.join(","));
  },
};