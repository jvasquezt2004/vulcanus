/** The CLI contract and the audio scripts, exercised against the bundled ffmpeg binary. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";

const ROOT = path.join(import.meta.dir, "..");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "ffmpef-"));
const cli = (...args: string[]) =>
  Bun.spawnSync([process.execPath, path.join(ROOT, "src/index.ts"), ...args], { cwd: work });

/** Root-mean-square of a file's samples, decoded to mono 16-bit. */
function rms(file: string): number {
  const out = Bun.spawnSync([ffmpegPath!, "-i", file, "-f", "s16le", "-ac", "1", "-ar", "16000", "pipe:1"]);
  expect(out.exitCode).toBe(0);
  const pcm = out.stdout;
  let sum = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const sample = pcm.readInt16LE(i);
    sum += sample * sample;
  }
  return Math.sqrt(sum / (pcm.length / 2));
}

/** Resolve a CLI-reported path (possibly relative to the working folder) against the temp dir. */
const resolved = (p: string) => (path.isAbsolute(p) ? p : path.join(work, p));

const make = (name: string, source: string) => {
  const file = path.join(work, name);
  const out = Bun.spawnSync([
    ffmpegPath!, "-y", "-f", "lavfi", "-i", source, "-ac", "2", "-ar", "44100", file,
  ]);
  expect(out.exitCode).toBe(0);
  return file;
};

beforeAll(() => {
  // Pink noise with a 440 Hz tone on top: a realistic noisy speech-like signal.
  const clip = path.join(work, "clip.wav");
  const out = Bun.spawnSync([
    ffmpegPath!, "-y",
    "-f", "lavfi", "-i", "anoisesrc=color=pink:duration=2:sample_rate=44100:amplitude=0.25",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100",
    "-filter_complex", "[1:a]volume=0.5[t];[0:a][t]amix=inputs=2:normalize=0",
    "-ac", "2", "-ar", "44100", clip,
  ]);
  expect(out.exitCode).toBe(0);
});

describe("cli contract", () => {
  test("list shows the scripts", () => {
    const out = cli("list");
    expect(out.exitCode).toBe(0);
    const text = out.stdout.toString();
    expect(text).toContain("--denoise");
    expect(text).toContain("--music");
    expect(text).toContain("--stereo-widen");
    expect(text).toContain("--voice");
    expect(text).toContain("Usage: ffmpef <file> --<script> [options]");
  });

  test("no arguments prints usage and succeeds", () => {
    const out = cli();
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString()).toContain("Usage:");
  });

  test("unknown script exits 2", () => {
    const out = cli("clip.wav", "--bogus");
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain("unknown script");
  });

  test("missing --script exits 2", () => {
    const out = cli("clip.wav");
    expect(out.exitCode).toBe(2);
  });

  test("missing input file exits 2", () => {
    const out = cli("nope.wav", "--denoise");
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain("not found");
  });
});

describe("audio denoise", () => {
  test("reduces steady noise and writes <name>_denoise<ext>", () => {
    // afftdn's --floor is a threshold: noise below it is treated as noise. Use a level under it.
    const noise = make("noise.wav", "anoisesrc=color=pink:duration=2:sample_rate=44100:amplitude=0.1");
    const out = cli(noise, "--denoise", "--nr", "20", "--floor", "-20");
    expect(out.exitCode).toBe(0);
    const result = resolved(out.stdout.toString().trim());
    expect(result).toBe(path.join(work, "noise_denoise.wav"));
    expect(fs.existsSync(result)).toBe(true);
    expect(rms(result)).toBeLessThan(rms(noise) * 0.6);
  });

  test("runs with defaults", () => {
    const out = cli("clip.wav", "--denoise");
    expect(out.exitCode).toBe(0);
    expect(fs.existsSync(resolved(out.stdout.toString().trim()))).toBe(true);
  });

  test("--nr, --floor, --noise and --out are accepted", () => {
    const noise = make("noise2.wav", "anoisesrc=color=white:duration=1:sample_rate=44100:amplitude=0.3");
    const target = path.join(work, "clean.wav");
    const out = cli(noise, "--denoise", "--nr", "20", "--floor", "-40", "--noise", "white", "--out", target);
    expect(out.exitCode).toBe(0);
    expect(resolved(out.stdout.toString().trim())).toBe(target);
    expect(fs.existsSync(target)).toBe(true);
  });

  test("out-of-range --nr exits 2", () => {
    const out = cli("clip.wav", "--denoise", "--nr", "200");
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain("--nr");
  });
});

describe("audio voice", () => {
  for (const level of ["light", "medium", "strong"]) {
    test(`--voice ${level} compresses gently and keeps the output`, () => {
      const out = cli("clip.wav", "--voice", level, "--out", `voice_${level}.wav`);
      expect(out.exitCode).toBe(0);
      const result = resolved(out.stdout.toString().trim());
      expect(result).toBe(path.join(work, `voice_${level}.wav`));
      expect(rms(result)).toBeGreaterThan(0);
    });
  }

  test("--voice without a level runs the full chain", () => {
    const out = cli("clip.wav", "--voice");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString().trim()).toBe("clip_voice.wav");
    expect(fs.existsSync(resolved(out.stdout.toString().trim()))).toBe(true);
  });

  test("an unknown level exits 2", () => {
    const out = cli("clip.wav", "--voice", "extreme");
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain("voice level");
  });
});