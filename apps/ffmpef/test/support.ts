/** Shared fixtures for the ffmpef tests: a temp workspace, a CLI runner and audio measurements. */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";

export const ROOT = path.join(import.meta.dir, "..");
export const work = fs.mkdtempSync(path.join(os.tmpdir(), "ffmpef-"));
export const ffmpeg = ffmpegPath!;

export const cli = (...args: string[]) =>
  Bun.spawnSync([process.execPath, path.join(ROOT, "src/index.ts"), ...args], { cwd: work });

/** Resolve a CLI-reported path (possibly relative to the working folder) against the temp dir. */
export const resolved = (p: string) => (path.isAbsolute(p) ? p : path.join(work, p));

/** Run the bundled ffmpeg to build a fixture; throws with stderr on failure. */
export function makeFixture(name: string, args: string[]): string {
  const file = path.join(work, name);
  const out = Bun.spawnSync([ffmpeg, "-y", ...args, file]);
  if (out.exitCode !== 0) throw new Error(`fixture ${name} failed: ${out.stderr.toString().slice(-400)}`);
  return file;
}

/**
 * RMS of a decoded file, in an optional time window.
 * `mono`: plain RMS. `side`: RMS of (L-R), the stereo side component.
 */
export function measure(file: string, mode: "mono" | "side" = "mono", fromSec = 0, toSec = Number.POSITIVE_INFINITY): number {
  const side = mode === "side";
  const out = Bun.spawnSync([ffmpeg, "-i", file, "-f", "s16le", "-ac", side ? "2" : "1", "-ar", "16000", "pipe:1"]);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  const buf = out.stdout;
  const from = Math.floor(fromSec * 16000);
  const bytesPerFrame = side ? 4 : 2; // stereo 16 kHz s16le: 4 bytes per frame, mono: 2
  const to = Math.min(Math.floor(buf.length / bytesPerFrame), Math.floor(toSec * 16000));
  let sum = 0;
  let n = 0;
  if (side) {
    for (let frame = from; frame < to; frame++) {
      const l = buf.readInt16LE(frame * 4);
      const r = buf.readInt16LE(frame * 4 + 2);
      const d = l - r;
      sum += d * d;
      n++;
    }
  } else {
    for (let frame = from; frame < to; frame++) {
      const s = buf.readInt16LE(frame * 2);
      sum += s * s;
      n++;
    }
  }
  return n > 0 ? Math.sqrt(sum / n) : 0;
}
/** Sample peak (astats, float) and true peak (ebur128) of a file's audio, in dB. */
export function peaks(file: string): { sample: number; truePeak: number } {
  const out = Bun.spawnSync([ffmpeg, "-hide_banner", "-i", file, "-map", "0:a:0", "-af", "astats=measure_perchannel=0,ebur128=peak=true", "-f", "null", "-"]);
  const text = out.stderr.toString();
  const sample = /Peak level dB:\s*(-?[\d.]+|-inf)/.exec(text)?.[1];
  const truePeak = [...text.matchAll(/True peak:\s*\n\s*Peak:\s*(-?[\d.]+|-inf)/g)].pop()?.[1];
  return { sample: Number(sample ?? Number.NaN), truePeak: Number(truePeak ?? Number.NaN) };
}

/** Integrated loudness (LUFS, ebur128) of a file's first audio stream. */
export function integratedLoudness(file: string): number {
  const out = Bun.spawnSync([ffmpeg, "-hide_banner", "-i", file, "-map", "0:a:0", "-af", "ebur128", "-f", "null", "-"]);
  const found = [...out.stderr.toString().matchAll(/\bI:\s*(-?[\d.]+)\s*LUFS/g)].pop()?.[1];
  return Number(found ?? Number.NaN);
}
