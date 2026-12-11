/** --denoise: background noise reduction with the FFT denoiser (afftdn).
 *
 * afftdn only works when its noise model matches the recording: the default white profile barely
 * touches room noise (pink/brown, weighted to the lows), and a floor set far under the real one
 * does nothing at all. Without --noise/--floor the script therefore tunes itself: it measures
 * 50 ms windows (the quiet ones, between words, are the noise floor; the loud ones the voice),
 * tries each profile and floor on the excerpt with the most room tone, and keeps the setting that
 * lowers the floor most while the voice loses at most SPEECH_LOSS_DB. --noise and --floor pin
 * those values instead.
 */
import { applyAudioFilter, audioSource, probe, runFfmpegCapture, type Options, type Script } from "../src/shared";

const NOISE_TYPES = ["white", "vinyl", "shellac", "custom"] as const;
type NoiseType = (typeof NOISE_TYPES)[number];

/** Level-analysis window, in seconds: short enough to land in the gaps between words. */
const WINDOW = 0.05;
/** Length of the trial excerpt, in seconds. */
const EXCERPT = 8;
/** The most level the speech (the loud windows) may lose for a setting to count. */
const SPEECH_LOSS_DB = 1;

/** A chosen afftdn setting, and what it achieved on the trial excerpt. */
export interface DenoiseSetting {
  noise: NoiseType;
  floor: number;
  nr: number;
  /** Measured drop of the noise floor (the quiet windows) on the trial excerpt, in dB, when tuned. */
  reduction?: number;
}

export function afftdnFilter(setting: DenoiseSetting): string {
  return `afftdn=nr=${setting.nr}:noise_floor=${setting.floor}:noise_type=${setting.noise}`;
}

/** The value at a fraction (0-1) of a sorted list. */
function percentile(sorted: number[], fraction: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * fraction)))]!;
}

/** Levels (dB) of WINDOW-long windows of the audio, optionally only an excerpt and after a filter:
 *  the noise floor is the 10th percentile (between words), the speech the 90th. */
async function levels(input: string, options: Options, sampleRate: number, excerpt?: { start: number }, filter?: string): Promise<{ noise: number; speech: number; byTime: { time: number; level: number }[] }> {
  const chain = [
    filter,
    "aformat=channel_layouts=mono",
    `asetnsamples=n=${Math.round(sampleRate * WINDOW)}`,
    "astats=metadata=1:reset=1",
    "ametadata=print:key=lavfi.astats.Overall.RMS_level",
  ].filter(Boolean).join(",");
  const range = excerpt === undefined ? [] : ["-ss", String(excerpt.start), "-t", String(EXCERPT)];
  const stderr = await runFfmpegCapture([...range, "-i", input, "-map", audioSource(options), "-af", chain, "-f", "null", "-"]);
  const byTime: { time: number; level: number }[] = [];
  let time: number | undefined;
  for (const line of stderr.split("\n")) {
    const pts = /pts_time:(-?[\d.]+)/.exec(line);
    if (pts) time = Number(pts[1]);
    const rms = /RMS_level=(-?[\d.]+|-inf)/.exec(line);
    if (rms && time !== undefined && rms[1] !== "-inf") byTime.push({ time, level: Number(rms[1]) });
  }
  const sorted = byTime.map((entry) => entry.level).sort((a, b) => a - b);
  if (sorted.length === 0) return { noise: Number.NEGATIVE_INFINITY, speech: Number.NEGATIVE_INFINITY, byTime };
  return { noise: percentile(sorted, 0.1), speech: percentile(sorted, 0.9), byTime };
}

/** Tune afftdn to this recording (see the module comment); undefined when it is too short or has
 *  no level contrast to tell noise from signal, in which case the caller uses fixed defaults. */
export async function tuneDenoise(input: string, options: Options, nr: number, pinned: { noise?: NoiseType; floor?: number } = {}): Promise<DenoiseSetting | undefined> {
  const info = await probe(input);
  if (!info.hasAudio || info.duration === undefined || info.duration < 1) return undefined;
  const rate = info.sampleRate ?? 48000;
  // The trial excerpt: the EXCERPT seconds with the most quiet windows (the most room tone).
  const whole = await levels(input, options, rate);
  if (whole.byTime.length < 20) return undefined;
  const quietLine = whole.noise + 3;
  let start = 0;
  if (info.duration > EXCERPT) {
    let bestCount = -1;
    for (let from = 0; from + EXCERPT <= info.duration; from += 1) {
      const count = whole.byTime.filter((w) => w.time >= from && w.time < from + EXCERPT && w.level <= quietLine).length;
      if (count > bestCount) [bestCount, start] = [count, from];
    }
  }
  const excerpt = { start };
  const before = await levels(input, options, rate, excerpt);
  if (before.speech - before.noise < 6) return undefined; // no gaps to learn the noise from

  const noises: NoiseType[] = pinned.noise !== undefined ? [pinned.noise] : ["white", "vinyl", "shellac"];
  const floors = pinned.floor !== undefined
    ? [pinned.floor]
    : [...new Set([0, 5, 10].map((offset) => Math.round(Math.max(-80, Math.min(-20, before.noise + offset)))))];
  let best: DenoiseSetting | undefined;
  for (const noise of noises) {
    for (const floor of floors) {
      const setting: DenoiseSetting = { noise, floor, nr };
      const after = await levels(input, options, rate, excerpt, afftdnFilter(setting));
      const reduction = before.noise - after.noise;
      const speechLoss = before.speech - after.speech;
      if (reduction > (best?.reduction ?? 0) && speechLoss <= SPEECH_LOSS_DB) best = { ...setting, reduction };
    }
  }
  return best;
}

export const denoise: Script = {
  name: "denoise",
  description: "Reduce background noise with an FFT denoiser, tuned to the recording's own room tone.",
  usage:
    "--nr <dB> reduction amount 0.01-97 (default 20); --noise white|vinyl|shellac|custom and --floor <dB> (-80..-20) " +
    "pin the noise model (default: tuned on the quietest stretch: white suits hiss, vinyl suits room tone and rumble)",
  async run(input: string, options: Options): Promise<string> {
    const nr = options.range("nr", options.number("nr", 20), 0.01, 97);
    const pinnedFloor = options.has("floor") ? options.range("floor", options.number("floor", -50), -80, -20) : undefined;
    const pinnedNoise = options.has("noise") ? options.pick("noise", NOISE_TYPES, "white") : undefined;
    let setting: DenoiseSetting | undefined;
    if (pinnedFloor === undefined || pinnedNoise === undefined) {
      setting = await tuneDenoise(input, options, nr, { noise: pinnedNoise, floor: pinnedFloor });
      if (setting !== undefined) {
        console.error(
          `ffmpef: denoise tuned to ${setting.noise} noise, floor ${setting.floor} dB ` +
            `(${setting.reduction!.toFixed(1)} dB less noise in the quietest stretch)`,
        );
      }
    }
    setting ??= { noise: pinnedNoise ?? "white", floor: pinnedFloor ?? -50, nr };
    return applyAudioFilter(input, "denoise", options, afftdnFilter(setting));
  },
};
