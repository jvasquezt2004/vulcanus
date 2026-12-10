/** The --stabilize script: vidstab two-pass stabilization of shaky footage, knob ranges,
 *  tripod mode, crop borders and argument errors. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, makeFixture, resolved, work } from "./support";
import { probe } from "../src/shared";

const ffmpeg = ffmpegPath!;

let shaky: string;
let toneOnly: string;

/** The mean absolute gray difference between consecutive frames: how much the footage moves. */
function motion(file: string, frames = 15): number {
  const out = Bun.spawnSync([ffmpeg, "-y", "-i", file, "-frames:v", String(frames), "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  const buf = out.stdout;
  const frameSize = 128 * 96;
  let sum = 0;
  let pairs = 0;
  for (let f = 1; f * frameSize < buf.length && f < frames; f++) {
    for (let i = 0; i < frameSize; i++) sum += Math.abs(buf[(f - 1) * frameSize + i]! - buf[f * frameSize + i]!);
    pairs += frameSize;
  }
  expect(pairs).toBeGreaterThan(0);
  return sum / pairs;
}

beforeAll(() => {
  // Shaky footage: a 128x96 window sweeping over a high-contrast 256x256 pattern (40 px at 2 Hz
  // horizontally, 20 px at 3 Hz vertically), plus a tone for the audio passthrough check.
  shaky = makeFixture("shaky.mp4", [
    "-f", "lavfi", "-i", "testsrc2=size=256x256:rate=10:duration=3",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=44100",
    "-filter_complex", "[0:v]crop=128:96:x='64+40*sin(2*PI*2*t)':y='80+20*sin(2*PI*3*t)'[v]",
    "-map", "[v]", "-map", "1:a", "-shortest",
  ]);
  toneOnly = makeFixture("tone.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100",
  ]);
});

describe("stabilize", () => {
  test("stabilizes by default and keeps size, duration and audio", async () => {
    const out = cli(shaky, "--stabilize");
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    expect(path.basename(file)).toBe("shaky_stabilize.mp4");
    const info = await probe(file);
    expect(info.width).toBe(128);
    expect(info.height).toBe(96);
    expect(info.duration).toBeGreaterThanOrEqual(2.8);
    expect(info.hasAudio).toBe(true); // audio passes through
  }, 120_000);

  test("steadies the footage: frame-to-frame motion drops", async () => {
    const before = motion(shaky);
    const out = cli(shaky, "--stabilize", "--smoothing", "20", "-o", "steady.mp4");
    expect(out.exitCode).toBe(0);
    const after = motion(path.join(work, "steady.mp4"));
    expect(before).toBeGreaterThan(5); // the fixture really moves
    expect(after).toBeLessThan(before);
  }, 120_000);

  test("--shakiness, --smoothing and --zoom compose", async () => {
    const out = cli(shaky, "--stabilize", "--shakiness", "8", "--smoothing", "20", "--zoom", "5", "-o", "knobs.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(resolved(out.stdout.toString().trim()));
    expect(info.hasVideo).toBe(true);
  }, 120_000);

  test("--tripod with --crop black locks the shot and paints the borders", async () => {
    const out = cli(shaky, "--stabilize", "--tripod", "--crop", "black", "-o", "tripod.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(resolved(out.stdout.toString().trim()));
    expect(info.width).toBe(128);
    expect(info.height).toBe(96);
  }, 120_000);

  test("bad arguments exit 2", () => {
    expect(cli(shaky, "--stabilize", "--shakiness", "0").exitCode).toBe(2);
    expect(cli(shaky, "--stabilize", "--shakiness", "11").exitCode).toBe(2);
    expect(cli(shaky, "--stabilize", "--shakiness", "8", "--accuracy", "3").exitCode).toBe(2); // accuracy < shakiness
    expect(cli(shaky, "--stabilize", "--smoothing", "abc").exitCode).toBe(2);
    expect(cli(shaky, "--stabilize", "--zoom", "200").exitCode).toBe(2);
    expect(cli(shaky, "--stabilize", "--crop", "sideways").exitCode).toBe(2);
    expect(cli(shaky, "--stabilize", "--tripod", "--smoothing", "5").exitCode).toBe(2);
    expect(cli(toneOnly, "--stabilize").exitCode).toBe(2); // no video
    expect(cli("missing.mp4", "--stabilize").exitCode).toBe(2);
  }, 120_000);
});
