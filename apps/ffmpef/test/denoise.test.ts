/** The --denoise script: hqdn3d video denoising (defaults, --strength presets, explicit
 *  luma/chroma spatial+temporal strengths), the FFT-denoiser delegation for audio files,
 *  and the argument errors around them. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, makeFixture, work } from "./support";
import { probe } from "../src/shared";

const ffmpeg = ffmpegPath!;

let noisy: string;
let noiseWav: string;

/** Mean absolute difference between the first two decoded frames (temporal noise level). */
function temporalDiff(file: string): number {
  const out = Bun.spawnSync([ffmpeg, "-y", "-i", file, "-vframes", "2", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  const size = 320 * 240;
  const a = out.stdout.subarray(0, size);
  const b = out.stdout.subarray(size, 2 * size);
  let sum = 0;
  for (let i = 0; i < size; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / size;
}

beforeAll(() => {
  // Static bars with heavy temporal+uniform noise, kept lossless so the noise survives in the
  // file (a lossy intermediate would encode most of it away before --denoise ever sees it).
  noisy = makeFixture("noisy.mkv", [
    "-f", "lavfi", "-i", "smptehdbars=s=320x240:r=25:d=2",
    "-vf", "noise=alls=50:allf=t+u",
    "-c:v", "libx264", "-qp", "0",
  ]);
  noiseWav = makeFixture("noise.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100",
    "-af", "volume=0.1",
  ]);
});

describe("denoise (video)", () => {
  test("defaults run hqdn3d and keep the frame size", async () => {
    const out = cli(noisy, "--denoise");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString().trim()).toBe(path.join(work, "noisy_denoise.mkv"));
    const info = await probe(path.join(work, "noisy_denoise.mkv"));
    expect(info.hasVideo).toBe(true);
    expect(info.width).toBe(320);
    expect(info.height).toBe(240);
  }, 60_000);

  test("--strength high runs", async () => {
    const out = cli(noisy, "--denoise", "--strength", "high", "-o", "high.mp4");
    expect(out.exitCode).toBe(0);
    expect((await probe(path.join(work, "high.mp4"))).hasVideo).toBe(true);
  }, 60_000);

  test("explicit strengths cut the temporal noise", async () => {
    const before = temporalDiff(noisy);
    const out = cli(
      noisy, "--denoise",
      "--luma-spatial", "16", "--chroma-spatial", "12", "--luma-temporal", "24", "--chroma-temporal", "18",
      "-o", "strong.mp4",
    );
    expect(out.exitCode).toBe(0);
    const after = temporalDiff(path.join(work, "strong.mp4"));
    expect(after).toBeLessThan(before * 0.7); // the strong setting smooths the noise measurably
  }, 60_000);
});

describe("denoise (audio delegation)", () => {
  test("audio files keep the FFT denoiser", async () => {
    const out = cli(noiseWav, "--denoise", "--nr", "20", "--floor", "-30");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString().trim()).toBe(path.join(work, "noise_denoise.wav"));
    expect((await probe(path.join(work, "noise_denoise.wav"))).hasAudio).toBe(true);
  }, 60_000);
});

describe("denoise (errors)", () => {
  test("bad arguments exit 2", () => {
    expect(cli(noisy, "--denoise", "--strength", "extreme").exitCode).toBe(2);
    expect(cli(noisy, "--denoise", "--luma-spatial", "-1").exitCode).toBe(2);
    expect(cli(noisy, "--denoise", "--strength", "high", "--luma-spatial", "6").exitCode).toBe(2); // both set the anchor
    expect(cli(noisy, "--denoise", "--nr", "20").exitCode).toBe(2); // audio option on a video
    expect(cli(noiseWav, "--denoise", "--strength", "high").exitCode).toBe(2); // video option on audio
    expect(cli("missing.mkv", "--denoise").exitCode).toBe(2);
  }, 120_000);
});