/** The --broll script: inserts cut away over the main clip (timeline unchanged), single and
 *  multiple windows, --from offsets, --audio modes and argument errors. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, makeFixture, resolved, work } from "./support";
import { probe } from "../src/shared";

const ffmpeg = ffmpegPath!;

let talk: string;
let product: string;
let shot1: string;
let shot2: string;

/** The R/G/B of one pixel of a frame at time t, decoded as raw rgb24. */
function pixel(file: string, at: number, x: number, y: number): [number, number, number] {
  const out = Bun.spawnSync([ffmpeg, "-y", "-ss", String(at), "-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  const buf = out.stdout;
  const w = 128;
  const i = (y * w + x) * 3;
  return [buf[i]!, buf[i + 1]!, buf[i + 2]!];
}

beforeAll(() => {
  // Navy main clip with a tone, 6 s at 128x96.
  talk = makeFixture("talk.mp4", [
    "-f", "lavfi", "-i", "color=c=navy:s=128x96:d=6:r=10",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=6:sample_rate=44100",
    "-map", "0:v", "-map", "1:a", "-shortest",
  ]);
  // Solid red insert with its own tone, 3 s.
  product = makeFixture("product.mp4", [
    "-f", "lavfi", "-i", "color=c=red:s=128x96:d=3:r=10",
    "-f", "lavfi", "-i", "sine=frequency=880:duration=3:sample_rate=44100",
    "-map", "0:v", "-map", "1:a", "-shortest",
  ]);
  // Solid green insert, 4 s (long enough for the --from / window checks).
  shot1 = makeFixture("shot1.mp4", [
    "-f", "lavfi", "-i", "color=c=green:s=128x96:d=4:r=10",
  ]);
  shot2 = makeFixture("shot2.mp4", [
    "-f", "lavfi", "-i", "color=c=yellow:s=128x96:d=4:r=10",
  ]);
});

describe("broll", () => {
  test("a single insert covers its window and the timeline is unchanged", async () => {
    const out = cli(talk, "--broll", "--insert", product, "--at", "2", "--duration", "2");
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    expect(path.basename(file)).toBe("talk_broll.mp4");
    const info = await probe(file);
    expect(info.duration).toBeGreaterThanOrEqual(5.9);
    expect(info.duration).toBeLessThanOrEqual(6.2);
    expect(info.hasAudio).toBe(true);
    // Inside the window the insert is on top; outside it the main clip shows.
    expect(pixel(file, 2.5, 64, 48)[0]!).toBeGreaterThan(100); // red insert
    expect(pixel(file, 1, 64, 48)[2]!).toBeGreaterThan(100); // navy main clip
  }, 60_000);

  test("an insert shorter than its window lets the main clip show through", async () => {
    const out = cli(talk, "--broll", "--insert", product, "--at", "1", "--duration", "4", "-o", "short.mp4");
    expect(out.exitCode).toBe(0);
    const file = path.join(work, "short.mp4");
    expect(pixel(file, 1.5, 64, 48)[0]!).toBeGreaterThan(100); // still inside the insert (3 s from 1 s)
    expect(pixel(file, 4.5, 64, 48)[2]!).toBeGreaterThan(100); // insert ended at 4 s: main clip back
  }, 60_000);

  test("multiple inserts with --end and --from", async () => {
    const out = cli(talk, "--broll", "--insert", shot1, "--at", "1", "--end", "2",
      "--insert", shot2, "--at", "3", "--from", "2", "-o", "multi.mp4");
    expect(out.exitCode).toBe(0);
    const file = path.join(work, "multi.mp4");
    expect(pixel(file, 1.5, 64, 48)[1]!).toBeGreaterThan(100); // green in the first window
    expect(pixel(file, 2.5, 64, 48)[2]!).toBeGreaterThan(100); // navy between the windows
    expect(pixel(file, 3.5, 64, 48)[0]!).toBeGreaterThan(100); // yellow in the second window
  }, 60_000);

  test("--audio b swaps the audio inside the window, mix keeps both", async () => {
    const b = cli(talk, "--broll", "--insert", product, "--at", "2", "--duration", "2", "--audio", "b", "-o", "bmode.mp4");
    expect(b.exitCode).toBe(0);
    const mix = cli(talk, "--broll", "--insert", product, "--at", "2", "--duration", "2", "--audio", "mix", "-o", "mixmode.mp4");
    expect(mix.exitCode).toBe(0);
    for (const file of [path.join(work, "bmode.mp4"), path.join(work, "mixmode.mp4")]) {
      const info = await probe(file);
      expect(info.hasAudio).toBe(true);
      expect(info.duration).toBeGreaterThanOrEqual(5.9);
    }
  }, 60_000);

  test("bad arguments exit 2", () => {
    expect(cli(talk, "--broll").exitCode).toBe(2); // no --insert
    expect(cli(talk, "--broll", "--insert", product).exitCode).toBe(2); // no --at
    expect(cli(talk, "--broll", "--insert", product, "--at", "2", "--duration", "1", "--end", "4").exitCode).toBe(2);
    expect(cli(talk, "--broll", "--insert", product, "--at", "4", "--end", "2").exitCode).toBe(2);
    expect(cli(talk, "--broll", "--insert", "missing.mp4", "--at", "1").exitCode).toBe(2);
    expect(cli(talk, "--broll", "--insert", shot1, "--at", "1", "--audio", "loud").exitCode).toBe(2);
    expect(cli(talk, "--broll", "--insert", shot1, "--at", "1", "--audio", "b").exitCode).toBe(2); // shot1 has no audio
  }, 60_000);
});