/** --loudness: two-pass EBU R128 loudness normalisation, or a measurement report.
 *
 *   ffmpef input.mp4 --loudness                       # -14 LUFS integrated, -1 dBTP
 *   ffmpef podcast.wav --loudness -I -16 --tp -1.5 -o podcast_norm.wav
 *   ffmpef input.mp4 --loudness --measure-only        # report, write nothing
 *   ffmpef music.wav --loudness --lra 7               # tighter loudness-range target
 *
 * The normalisation measures the input with loudnorm (print_format=json), then applies the exact
 * gain to the target; when that gain would push the true peak over --tp, a 4x-oversampled limiter
 * holds the peaks under it (see normalize.ts). An explicit --lra uses loudnorm's second pass
 * instead, which compresses a wider loudness range down to --lra. --measure-only instead reports
 * the integrated loudness, loudness range, true peak, per-octave-band mean levels and the stereo
 * width (side-energy share of the mid/side mix) on stdout and writes nothing.
 */
import { normalizeFilter } from "./normalize";
import { channelCount, CliError, ffmpegBinary, isAudioOnlyExt, outputPath, probe, runFfmpeg, runFfmpegCapture, type Options, type Script } from "../src/shared";

/** Octave-band centres (Hz) for the spectral report; bands above the source Nyquist are skipped. */
const BANDS = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

/** loudnorm's print_format=json block (pass 1: the input; pass 2: the normalised output). */
interface Loudnorm {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  output_i?: string;
  output_tp?: string;
  normalization_type?: string;
  target_offset?: string;
}

function numberOption(options: Options, names: string[], fallback: number): number {
  for (const name of names) {
    const raw = options.optional(name);
    if (raw !== undefined) {
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new CliError(`--${name} needs a number, got ${JSON.stringify(raw)}`);
      return value;
    }
  }
  return fallback;
}

/** Measure the input against the loudnorm targets (the measured values do not depend on them). */
async function measure(input: string, i: number, tp: number, lra: number): Promise<Loudnorm> {
  const stderr = await runFfmpegCapture([
    "-i", input,
    "-af", `loudnorm=I=${i}:TP=${tp}:LRA=${lra}:print_format=json`,
    "-f", "null", "-",
  ]);
  const parsed = JSON.parse(/\{[\s\S]*?\}/.exec(stderr)?.[0] ?? "{}") as Partial<Loudnorm>;
  if (parsed.input_i === undefined) {
    throw new Error(`loudnorm produced no measurement for ${input}`);
  }
  return parsed as Loudnorm;
}

/** Mean level (dB, volumedetect) in each audible octave band; one graph, branches in band order. */
async function bandLevels(input: string, sampleRate: number | undefined): Promise<[number, string][]> {
  const nyquist = sampleRate === undefined ? Number.POSITIVE_INFINITY : sampleRate / 2;
  const bands = BANDS.filter((center) => center < nyquist * 0.9);
  const filters = [`[0:a]asplit=${bands.length}${bands.map((_b, i) => `[b${i}]`).join("")}`];
  bands.forEach((center, i) => filters.push(`[b${i}]bandpass=f=${center}:width_type=o:w=1,volumedetect[v${i}]`));
  const args = ["-i", input, "-filter_complex", filters.join(";")];
  for (let i = 0; i < bands.length; i++) args.push("-map", `[v${i}]`);
  args.push("-f", "null", "-");
  const stderr = await runFfmpegCapture(args);
  // volumedetect stats log per filter instance; instance order is the graph (band) order.
  const found = [...stderr.matchAll(/\[Parsed_volumedetect_(\d+)[^\n]*mean_volume:\s*(-?[\d.]+|-inf)\s*dB/g)]
    .map((m) => ({ instance: Number(m[1]), level: m[2]! }))
    .sort((a, b) => a.instance - b.instance);
  return bands.map((center, i) => [center, found[i]?.level ?? "?"]);
}

/** Stereo width of the decoded stereo mix: the side-energy share and the L/R correlation. */
async function stereoWidth(input: string): Promise<{ width: number; correlation: number } | undefined> {
  const proc = Bun.spawn(
    [ffmpegBinary(), "-hide_banner", "-nostdin", "-i", input, "-vn", "-ac", "2", "-ar", "8000", "-f", "s16le", "-acodec", "pcm_s16le", "pipe:1"],
    { stdout: "pipe", stderr: "pipe" },
  );
  let sumL2 = 0;
  let sumR2 = 0;
  let sumLR = 0;
  let leftover: number[] = [];
  for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
    const bytes = leftover.length > 0 ? new Uint8Array([...leftover, ...chunk]) : chunk;
    const frames = Math.floor(bytes.length / 4); // stereo s16le: 4 bytes per frame
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    for (let f = 0; f < frames; f++) {
      const l = view.getInt16(f * 4, true) / 32768;
      const r = view.getInt16(f * 4 + 2, true) / 32768;
      sumL2 += l * l;
      sumR2 += r * r;
      sumLR += l * r;
    }
    leftover = Array.from(bytes.subarray(frames * 4));
  }
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`ffmpeg exited with code ${code}:\n${stderr.trim().split("\n").slice(-4).join("\n")}`);
  }
  const energy = sumL2 + sumR2;
  if (energy <= 0) return undefined; // silence: no width to report
  const mid = (sumL2 + sumR2 + 2 * sumLR) / 4;
  const side = (sumL2 + sumR2 - 2 * sumLR) / 4;
  const denominator = Math.sqrt(sumL2 * sumR2);
  return {
    width: (100 * side) / (mid + side),
    correlation: denominator > 0 ? sumLR / denominator : 0,
  };
}

export const loudness: Script = {
  name: "loudness",
  description: "Normalise audio to a target loudness (EBU R128, two-pass loudnorm), or report loudness, octave bands and stereo width.",
  usage:
    "[--i LUFS, default -14] [--tp dBTP, default -1] [--lra LU, default 11] [-o OUT] | " +
    "--measure-only (prints integrated loudness, LRA, true peak, octave-band levels and stereo width, writes nothing)",
  async run(input: string, options: Options): Promise<string> {
    const info = await probe(input);
    if (!info.hasAudio) throw new CliError(`input has no audio: ${input}`);

    const targetI = numberOption(options, ["i", "I"], -14);
    const targetTP = numberOption(options, ["tp"], -1);
    const targetLRA = numberOption(options, ["lra"], 11);
    if (targetI < -70 || targetI > -5) throw new CliError(`--i must be between -70 and -5 LUFS, got ${targetI}`);
    if (targetTP < -9 || targetTP > 0) throw new CliError(`--tp must be between -9 and 0 dBTP, got ${targetTP}`);
    if (targetLRA < 1 || targetLRA > 50) throw new CliError(`--lra must be between 1 and 50 LU, got ${targetLRA}`);

    if (options.has("measure-only")) {
      const measured = await measure(input, targetI, targetTP, targetLRA);
      console.log(`integrated loudness: ${measured.input_i} LUFS`);
      console.log(`loudness range:      ${measured.input_lra} LU`);
      console.log(`true peak:            ${measured.input_tp} dBTP`);
      console.log("octave bands (mean level):");
      for (const [center, level] of await bandLevels(input, info.sampleRate)) {
        console.log(`  ${String(center).padStart(6)} Hz  ${level} dB`);
      }
      if (channelCount(info.layout) === 1) {
        console.log("stereo width:        mono input");
      } else {
        const width = await stereoWidth(input);
        console.log(
          width === undefined
            ? "stereo width:        silent"
            : `stereo width:        ${width.width.toFixed(0)}% (side energy, correlation ${width.correlation.toFixed(2)})`,
        );
      }
      return ""; // the report is the result; the CLI prints nothing else
    }

    const measured = await measure(input, targetI, targetTP, targetLRA);
    const rate = info.sampleRate ?? 48000;
    // An explicit --lra asks for loudnorm's range control (its dynamic mode when the range is
    // wider); otherwise the gain is exact and a limiter only holds the true peak.
    const exact = options.has("lra") ? undefined : normalizeFilter(measured, targetI, targetTP, rate);
    const filter =
      exact ??
      `loudnorm=I=${targetI}:TP=${targetTP}:LRA=${targetLRA}` +
        `:measured_I=${Number(measured.input_i).toFixed(2)}:measured_TP=${Number(measured.input_tp).toFixed(2)}` +
        `:measured_LRA=${Number(measured.input_lra).toFixed(2)}:measured_thresh=${Number(measured.input_thresh).toFixed(2)}` +
        `:offset=${(Number(measured.target_offset) || 0).toFixed(2)}`;
    // loudnorm works internally at 192 kHz and leaves an odd channel layout on its output link,
    // so the rate goes back where it belongs with -ar on the output (an aresample filter fails).
    const output = outputPath(input, "loudness", options);
    const args = ["-i", input, "-af", filter, "-ar", String(rate)];
    if (isAudioOnlyExt(output)) args.push("-vn");
    else args.push("-c:v", "copy");
    args.push(output);
    await runFfmpegCapture(args);
    const result = await measure(output, targetI, targetTP, targetLRA);
    const how = exact === undefined ? "loudnorm" : exact.includes("alimiter") ? "gain + true-peak limiter" : "linear gain";
    console.error(
      `ffmpef: loudness ${measured.input_i} -> ${result.input_i} LUFS, ` +
        `TP ${measured.input_tp} -> ${result.input_tp} dBTP (${how})`,
    );
    return output;
  },
};
