/** Loudness normalisation as a plain gain plus a true-peak guard, shared by --loudness and --export.
 *
 * loudnorm's linear mode only applies when the gain leaves the true peak under the target and the
 * loudness range under --lra; otherwise it falls back to its dynamic mode, which compresses the
 * range and routinely misses the integrated target on wide-range material (a 5.1 film mix aimed
 * at -14 LUFS came out at -12 LUFS, +0.6 dBTP). Here the gain is always exact; when it would push
 * the peaks over the ceiling, a limiter running at 4x the sample rate (so it catches inter-sample
 * peaks) holds them just under it.
 */

/** The two numbers the normalisation needs from a loudnorm measurement pass. */
export interface Measured {
  input_i: string;
  input_tp: string;
}

/** Headroom the limiter keeps below the true-peak target, for the resampling back down. */
const LIMIT_MARGIN_DB = 0.3;

/** The gain in dB that moves the measured loudness onto the target (undefined for silence). */
export function loudnessGain(measured: Measured, targetI: number): number | undefined {
  const inputI = Number(measured.input_i);
  if (!Number.isFinite(inputI) || inputI <= -70) return undefined;
  return targetI - inputI;
}

/** The filter chain that brings the input to targetI with true peaks at or under targetTP;
 *  undefined when the input is silent (nothing to normalise). */
export function normalizeFilter(measured: Measured, targetI: number, targetTP: number, sampleRate: number): string | undefined {
  const gain = loudnessGain(measured, targetI);
  if (gain === undefined) return undefined;
  const volume = `volume=${gain.toFixed(2)}dB`;
  const inputTP = Number(measured.input_tp);
  if (Number.isFinite(inputTP) && inputTP + gain <= targetTP) return volume;
  const limit = 10 ** ((targetTP - LIMIT_MARGIN_DB) / 20);
  return (
    `${volume},aresample=${sampleRate * 4},` +
    `alimiter=limit=${limit.toFixed(4)}:level=disabled:attack=1:release=60,` +
    `aresample=${sampleRate}`
  );
}
