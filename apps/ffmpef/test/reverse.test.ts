/** The --reverse script: video and audio played backwards, --no-audio, and argument errors. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, makeFixture, resolved, work } from "./support";
import { probe } from "../src/shared";

let beat: string;
let toneOnly: string;

/** The mean absolute gray difference between one frame of two files at the given times. */
function frameDiff(a: string, atA: number, b: string, atB: number): number {
  const grab = (file: string, at: number) => {
    const out = Bun.spawnSync([ffmpegPath!, "-y", "-ss", String(at), "-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]);
    if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
    return out.stdout;
  };
  const fa = grab(a, atA);
  const fb = grab(b, atB);
  expect(fa.length).toBe(fb.length);
  let sum = 0;
  for (let i = 0; i < fa.length; i++) sum += Math.abs(fa[i]! - fb[i]!);
  return sum / fa.length;
}

beforeAll(() => {
  // 2 s of moving test-pattern video at 10 fps with a 440 Hz tone.
  beat = makeFixture("beat.mp4", [
    "-f", "lavfi", "-i", "testsrc2=size=64x64:rate=10:duration=2",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100",
    "-map", "0:v", "-map", "1:a", "-shortest",
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
  ]);
  toneOnly = makeFixture("tone.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100",
  ]);
});

describe("reverse", () => {
  test("plays the clip backwards, video and audio", async () => {
    const out = cli(beat, "--reverse");
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    expect(path.basename(file)).toBe("beat_reverse.mp4");
    const info = await probe(file);
    expect(info.duration).toBeGreaterThanOrEqual(1.8);
    expect(info.duration).toBeLessThanOrEqual(2.3);
    expect(info.hasAudio).toBe(true);
    // A quarter into the reversed clip the pattern must match the source running backwards
    // (t = 1.75 s), not the source at the same time (t = 0.25 s).
    const backwards = frameDiff(file, 0.25, beat, 1.75);
    const forwards = frameDiff(file, 0.25, beat, 0.25);
    expect(backwards).toBeLessThan(forwards);
  }, 60_000);

  test("--no-audio delivers the video without sound", async () => {
    const out = cli(beat, "--reverse", "--no-audio", "-o", "backwards.mp4");
    expect(out.exitCode).toBe(0);
    const file = path.join(work, "backwards.mp4");
    const info = await probe(file);
    expect(info.hasVideo).toBe(true);
    expect(info.hasAudio).toBe(false);
  }, 60_000);

  test("bad arguments exit 2", () => {
    expect(cli(toneOnly, "--reverse").exitCode).toBe(2); // no video
    expect(cli("missing.mp4", "--reverse").exitCode).toBe(2);
  }, 60_000);
});
