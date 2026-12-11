/** --eq: a typed parametric EQ; --eq-file: a third-octave curve from JSON.
 *
 *   ffmpef mix.wav --eq peak:1000:+3:q=1.0 --eq lowshelf:120:-2 --eq highpass:40 -o eq.wav
 *   ffmpef mix.wav --eq-file curve.json --eq-max-gain 6 -o eq.wav
 *
 * --eq specs are TYPE:FREQ[:GAIN][:q=WIDTH] with TYPE in peak|lowshelf|highshelf|highpass|lowpass.
 * --eq-file takes a JSON array of {freq, gain, q?} (or {"bands": [...)}), applied as peaking bands;
 * a band needing more than --eq-max-gain dB is refused.
 */
import * as fs from "node:fs";
import { applyAudioFilter, CliError, type Options, type Script } from "../src/shared";

const TYPES = ["peak", "lowshelf", "highshelf", "highpass", "lowpass"] as const;

function bandFilter(spec: string, maxGain: number): string {
  const [type, freqRaw, gainRaw, ...extra] = spec.split(":");
  if (!type || !freqRaw) {
    throw new CliError(`--eq needs TYPE:FREQ[:GAIN][:q=WIDTH], got ${JSON.stringify(spec)}`);
  }
  const freq = Number(freqRaw);
  if (!Number.isFinite(freq) || freq <= 0) {
    throw new CliError(`--eq ${JSON.stringify(spec)}: bad frequency ${JSON.stringify(freqRaw)}`);
  }
  const gain = gainRaw === undefined ? undefined : Number(gainRaw);
  if (gainRaw !== undefined && !Number.isFinite(gain)) {
    throw new CliError(`--eq ${JSON.stringify(spec)}: bad gain ${JSON.stringify(gainRaw)}`);
  }
  if (gain !== undefined && Math.abs(gain) > maxGain) {
    throw new CliError(`--eq ${JSON.stringify(spec)}: ${gain} dB exceeds --eq-max-gain ${maxGain}`);
  }
  const width = extra.map((kv) => /^q=([\d.]+)$/.exec(kv)).find(Boolean)?.[1];
  const widthArg = width ? `:w=${width}` : "";
  switch (type) {
    case "peak":
      if (gain === undefined) throw new CliError(`--eq ${JSON.stringify(spec)}: peak needs a gain`);
      return `equalizer=f=${freq}:g=${gain}${widthArg}`;
    case "lowshelf":
      if (gain === undefined) throw new CliError(`--eq ${JSON.stringify(spec)}: lowshelf needs a gain`);
      return `bass=f=${freq}:g=${gain}${widthArg}`;
    case "highshelf":
      if (gain === undefined) throw new CliError(`--eq ${JSON.stringify(spec)}: highshelf needs a gain`);
      return `treble=f=${freq}:g=${gain}${widthArg}`;
    case "highpass":
      return `highpass=f=${freq}`;
    case "lowpass":
      return `lowpass=f=${freq}`;
    default:
      throw new CliError(
        `--eq ${JSON.stringify(spec)}: unknown type ${JSON.stringify(type)}, expected one of ${TYPES.join(", ")}`,
      );
  }
}

interface CurveBand {
  freq?: number;
  f?: number;
  gain?: number;
  g?: number;
  q?: number;
}

function curveFilters(file: string, maxGain: number): string[] {
  if (!fs.existsSync(file)) throw new CliError(`curve file not found: ${file}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new CliError(`curve file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const raw = Array.isArray(parsed) ? parsed : (parsed as { bands?: unknown }).bands;
  if (!Array.isArray(raw)) {
    throw new CliError('curve file must be a JSON array of bands or {"bands": [...]}');
  }
  return raw.map((entry) => {
    const band = entry as CurveBand;
    const freq = band.freq ?? band.f;
    const gain = band.gain ?? band.g;
    if (freq === undefined || gain === undefined) {
      throw new CliError(`curve band ${JSON.stringify(entry)} needs freq and gain`);
    }
    if (Math.abs(gain) > maxGain) {
      throw new CliError(`band at ${freq} Hz needs ${gain} dB, more than --eq-max-gain ${maxGain}`);
    }
    return `equalizer=f=${freq}:g=${gain}${band.q ? `:w=${band.q}` : ""}`;
  });
}

export const eq: Script = {
  name: "eq",
  triggers: ["eq-file"],
  description: "Typed parametric EQ (--eq TYPE:FREQ[:GAIN][:q=WIDTH]) or a third-octave curve (--eq-file).",
  usage: "--eq repeats (peak|lowshelf|highshelf|highpass|lowpass); --eq-file CURVE.json; --eq-max-gain <dB> refuse bands above (default 12)",
  async run(input: string, options: Options): Promise<string> {
    const specs = options.all("eq");
    const curveFile = options.optional("eq-file");
    if (specs.length > 0 && curveFile !== undefined) {
      throw new CliError("use --eq or --eq-file, not both");
    }
    const maxGain = options.number("eq-max-gain", 12);
    const filters = curveFile !== undefined ? curveFilters(curveFile, maxGain) : specs.map((spec) => bandFilter(spec, maxGain));
    if (filters.length === 0) {
      throw new CliError("nothing to do: pass --eq TYPE:FREQ[:GAIN] or --eq-file CURVE.json");
    }
    return applyAudioFilter(input, "eq", options, filters.join(","));
  },
};