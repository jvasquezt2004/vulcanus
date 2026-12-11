/** --tempo: change the speed, keep the pitch; --length-samples pads or trims to an exact sample count.
 *
 *   ffmpef line.wav --tempo 1.25 --length-samples 96000 -o line_fit.wav   # faster, same pitch, exactly 2 s at 48 kHz
 */
import { applyAudioFilter, CliError, probe, sampleRateFor, type Options, type Script } from "../src/shared";

/** atempo is reliable between 0.5 and 2; chain instances for anything further out. */
function atempoChain(factor: number): string[] {
  const parts: string[] = [];
  let remaining = factor;
  while (remaining > 2) {
    parts.push("atempo=2");
    remaining /= 2;
  }
  while (remaining < 0.5) {
    parts.push("atempo=0.5");
    remaining /= 0.5;
  }
  parts.push(`atempo=${Number(remaining.toFixed(6))}`);
  return parts;
}

export const tempo: Script = {
  name: "tempo",
  description: "Change the speed while keeping the pitch; optionally pad or trim to an exact sample count.",
  usage: "--tempo <factor> (1.25 = 25% faster); --length-samples <N> exact output length; --sample-rate <Hz> resample",
  async run(input: string, options: Options): Promise<string> {
    const raw = options.last("tempo");
    const factor = typeof raw === "string" ? Number(raw) : Number.NaN;
    if (!Number.isFinite(factor) || factor <= 0) {
      throw new CliError(`--tempo needs a positive number, got ${JSON.stringify(raw === undefined ? "" : String(raw))}`);
    }
    const lengthRaw = options.optional("length-samples");
    let lengthSamples: number | undefined;
    if (lengthRaw !== undefined) {
      lengthSamples = Number(lengthRaw);
      if (!Number.isInteger(lengthSamples) || lengthSamples <= 0) {
        throw new CliError(`--length-samples needs a positive whole number, got ${JSON.stringify(lengthRaw)}`);
      }
    }
    const info = await probe(input);
    if (!info.hasAudio) throw new CliError(`input has no audio: ${input}`);
    const rate = sampleRateFor(options, info);
    const filters = atempoChain(factor);
    if (rate !== undefined) filters.push(`aresample=${rate}`);
    if (lengthSamples !== undefined) filters.push("apad", `atrim=end_sample=${lengthSamples}`);
    return applyAudioFilter(input, "tempo", options, filters.join(","));
  },
};