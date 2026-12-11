/** The --loop script: --times, --duration, --boomerang (forward+reversed passes), --crossfade
 *  seams, silent clips and argument errors. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, makeFixture, resolved, work } from "./support";
import { probe } from "../src/shared";

const ffmpeg = ffmpegPath!;

let beat: string;
let hush: string;
let toneOnly: string;

/** The mean absolute gray difference between one frame of two files at the given times. */
function frameDiff(a: string, atA: number, b: string, atB: number): number {
  const grab = (file: string, at: number) => {
    const out = Bun.spawnSync([ffmpeg, "-y", "-ss", String(at), "-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]);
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
  // 2 s of moving test-pattern video at 10 fps with a 440 Hz tone (the tone tells forward from
  // reversed audio; the pattern tells forward from reversed video).
  beat = makeFixture("beat.mp4", [
    "-f", "lavfi", "-i", "testsrc2=size=64x64:rate=10:duration=2",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100",
    "-map", "0:v", "-map", "1:a", "-shortest",
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
  ]);
  // The same pattern, silent.
  hush = makeFixture("hush.mp4", [
    "-f", "lavfi", "-i", "testsrc2=size=64x64:rate=10:duration=2",
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
  ]);
  toneOnly = makeFixture("tone.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100",
  ]);
});

describe("loop", () => {
  test("--times plays the clip that many times", async () => {
    const out = cli(beat, "--loop", "--times", "3");
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    expect(path.basename(file)).toBe("beat_loop.mp4");
    const info = await probe(file);
    expect(info.duration).toBeGreaterThanOrEqual(5.8);
    expect(info.duration).toBeLessThanOrEqual(6.3);
    expect(info.hasAudio).toBe(true);
  }, 60_000);

  test("--duration loops until the target and cuts the last pass at it", async () => {
    const out = cli(beat, "--loop", "--duration", "5", "-o", "five.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(resolved(out.stdout.toString().trim()));
    expect(info.duration).toBeGreaterThanOrEqual(4.8);
    expect(info.duration).toBeLessThanOrEqual(5.3); // three passes (6 s) trimmed to 5
  }, 60_000);

  test("--boomerang plays each pass forward then reversed", async () => {
    const out = cli(beat, "--loop", "--boomerang", "--times", "2", "-o", "bounce.mp4");
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    const info = await probe(file);
    expect(info.duration).toBeGreaterThanOrEqual(7.8); // two boomerang passes: 4 x 2 s
    expect(info.duration).toBeLessThanOrEqual(8.3);
    // Halfway into the reversed pass (t = 2.5 s) the pattern must match the source running
    // backwards (t = 1.5 s), not forwards (t = 0.5 s).
    const backwards = frameDiff(file, 2.5, beat, 1.5);
    const forwards = frameDiff(file, 2.5, beat, 0.5);
    expect(backwards).toBeLessThan(forwards);
  }, 60_000);

  test("--crossfade dissolves the seams, shortening the wall", async () => {
    const out = cli(beat, "--loop", "--crossfade", "0.5", "--times", "3", "-o", "blend.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(resolved(out.stdout.toString().trim()));
    // Three 2 s passes joined by two 0.5 s crossfades: 6 - 1 = 5 s.
    expect(info.duration).toBeGreaterThanOrEqual(4.7);
    expect(info.duration).toBeLessThanOrEqual(5.3);
    expect(info.hasAudio).toBe(true);
  }, 60_000);

  test("--crossfade with --duration reaches the target", async () => {
    const out = cli(beat, "--loop", "--crossfade", "1", "--duration", "30", "-o", "smoke.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(resolved(out.stdout.toString().trim()));
    expect(info.duration).toBeGreaterThanOrEqual(29.5);
    expect(info.duration).toBeLessThanOrEqual(30.5);
    expect(info.hasAudio).toBe(true);
  }, 120_000);

  test("a clip without audio loops silent", async () => {
    const out = cli(hush, "--loop", "--times", "2", "-o", "quiet.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(resolved(out.stdout.toString().trim()));
    expect(info.duration).toBeGreaterThanOrEqual(3.8);
    expect(info.duration).toBeLessThanOrEqual(4.3);
    expect(info.hasAudio).toBe(false);
  }, 60_000);

  test("bad arguments exit 2", () => {
    expect(cli(beat, "--loop").exitCode).toBe(2); // neither --times nor --duration
    expect(cli(beat, "--loop", "--times", "2", "--duration", "5").exitCode).toBe(2);
    expect(cli(beat, "--loop", "--times", "0").exitCode).toBe(2);
    expect(cli(beat, "--loop", "--times", "1.5").exitCode).toBe(2);
    expect(cli(beat, "--loop", "--duration", "-1").exitCode).toBe(2);
    expect(cli(beat, "--loop", "--crossfade", "abc", "--times", "2").exitCode).toBe(2);
    expect(cli(beat, "--loop", "--crossfade", "2", "--times", "2").exitCode).toBe(2); // not shorter than the clip
    expect(cli(toneOnly, "--loop", "--times", "2").exitCode).toBe(2); // no video
    expect(cli("missing.mp4", "--loop", "--times", "2").exitCode).toBe(2);
  }, 60_000);
});
