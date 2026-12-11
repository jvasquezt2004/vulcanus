/** The --grid script: cols x rows walls of clips, derived --cols/--rows, --pad empty cells,
 *  letterboxed tiles, --audio-from, --label and argument errors. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, makeFixture, resolved, work } from "./support";
import { probe } from "../src/shared";
import { fitLabel } from "../grid/grid";

const ffmpeg = ffmpegPath!;

let red: string;
let green: string;
let blue: string;
let yellow: string;
let tone: string;

/** The R/G/B of one pixel of a frame at time t, decoded as raw rgb24 (frame is w pixels wide). */
function pixel(file: string, at: number, x: number, y: number, w: number): [number, number, number] {
  const out = Bun.spawnSync([ffmpeg, "-y", "-ss", String(at), "-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  const buf = out.stdout;
  const i = (y * w + x) * 3;
  return [buf[i]!, buf[i + 1]!, buf[i + 2]!];
}

beforeAll(() => {
  // Landscape takes with tones; blue is portrait so letterboxing shows up in the wall.
  red = makeFixture("red.mp4", [
    "-f", "lavfi", "-i", "color=c=red:s=128x96:d=4:r=10",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=4:sample_rate=44100",
    "-map", "0:v", "-map", "1:a", "-shortest",
  ]);
  green = makeFixture("green.mp4", [
    "-f", "lavfi", "-i", "color=c=0x00ff00:s=128x96:d=6:r=10",
    "-f", "lavfi", "-i", "sine=frequency=550:duration=6:sample_rate=44100",
    "-map", "0:v", "-map", "1:a", "-shortest",
  ]);
  blue = makeFixture("blue.mp4", [
    "-f", "lavfi", "-i", "color=c=blue:s=96x128:d=3:r=10",
    "-f", "lavfi", "-i", "sine=frequency=660:duration=3:sample_rate=44100",
    "-map", "0:v", "-map", "1:a", "-shortest",
  ]);
  yellow = makeFixture("yellow.mp4", [
    "-f", "lavfi", "-i", "color=c=yellow:s=128x96:d=5:r=10",
  ]);
  tone = makeFixture("tone.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=44100",
  ]);
});

describe("grid", () => {
  test("composites clips into a cols x rows wall, letterboxed, silent, as long as the shortest", async () => {
    // Three clips in a 2x2 wall with --pad: 256x192 (cells of 128x96), 3 s long (blue is shortest).
    const out = cli(red, green, blue, "--grid", "--cols", "2", "--pad", "-o", "wall.mp4");
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    const info = await probe(file);
    expect(info.width).toBe(256);
    expect(info.height).toBe(192);
    expect(info.duration).toBeGreaterThanOrEqual(2.8);
    expect(info.duration).toBeLessThanOrEqual(3.3);
    expect(info.hasAudio).toBe(false); // silent unless --audio-from
    // Cell centres: red top-left, green top-right, blue (letterboxed) bottom-left, black pad bottom-right.
    expect(pixel(file, 1, 64, 48, 256)[0]!).toBeGreaterThan(150); // red
    expect(pixel(file, 1, 192, 48, 256)[1]!).toBeGreaterThan(150); // green
    expect(pixel(file, 1, 64, 144, 256)[2]!).toBeGreaterThan(150); // blue
    const [pr, pg, pb] = pixel(file, 1, 192, 144, 256);
    expect(pr!).toBeLessThan(40); // the --pad cell is the black fill
    expect(pg!).toBeLessThan(40);
    expect(pb!).toBeLessThan(40);
  }, 60_000);

  test("derives the missing --cols/--rows from the clip count", async () => {
    // Two clips, --cols 1: one column of two rows (128x192).
    const one = cli(red, green, "--grid", "--cols", "1", "-o", "column.mp4");
    expect(one.exitCode).toBe(0);
    const columnInfo = await probe(resolved(one.stdout.toString().trim()));
    expect(columnInfo.width).toBe(128);
    expect(columnInfo.height).toBe(192);
    // Two clips, --rows 1: two columns of one row.
    const row = cli(red, green, "--grid", "--rows", "1", "-o", "row.mp4");
    expect(row.exitCode).toBe(0);
    const rowInfo = await probe(resolved(row.stdout.toString().trim()));
    expect(rowInfo.width).toBe(256);
    expect(rowInfo.height).toBe(96);
    // The default wall is two columns.
    const wall = cli(red, green, blue, yellow, "--grid", "-o", "default.mp4");
    expect(wall.exitCode).toBe(0);
    const wallInfo = await probe(resolved(wall.stdout.toString().trim()));
    expect(wallInfo.width).toBe(256);
    expect(wallInfo.height).toBe(192); // 2x2 for four clips
  }, 60_000);

  test("--audio-from maps one clip's audio", async () => {
    const out = cli(red, green, "--grid", "--rows", "1", "--audio-from", "1", "-o", "voiced.mp4");
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    const info = await probe(file);
    expect(info.hasAudio).toBe(true);
    expect(info.duration).toBeGreaterThanOrEqual(3.8); // the wall still ends with the shortest clip
  }, 60_000);

  test("labels shrink to fit the cell, and very long ones are cut with an ellipsis", () => {
    const short = fitLabel("A", 640, 360);
    expect(short.fontSize).toBe(29); // 8% of the cell height
    const long = fitLabel("teaser_wildlife_slowmo_final_v3_color", 320, 180);
    expect(long.fontSize).toBeLessThan(14);
    expect([...long.text].length * long.fontSize * 0.62).toBeLessThanOrEqual(320 - 16);
    const huge = fitLabel("x".repeat(200), 320, 180);
    expect(huge.text.endsWith("…")).toBe(true);
    expect([...huge.text].length * huge.fontSize * 0.62).toBeLessThanOrEqual(320 - 16);
  });

  test("--label name and --label TEXT render without failing", async () => {
    const named = cli(red, yellow, "--grid", "--rows", "1", "--label", "name", "-o", "named.mp4");
    expect(named.exitCode).toBe(0);
    expect((await probe(resolved(named.stdout.toString().trim()))).hasVideo).toBe(true);
    const custom = cli(red, yellow, "--grid", "--rows", "1", "--label", "A/B", "-o", "custom.mp4");
    expect(custom.exitCode).toBe(0);
    expect((await probe(resolved(custom.stdout.toString().trim()))).hasVideo).toBe(true);
    // --label none is the default and always works.
    const none = cli(red, yellow, "--grid", "--rows", "1", "--label", "none", "-o", "plain.mp4");
    expect(none.exitCode).toBe(0);
  }, 60_000);

  test("bad arguments exit 2", () => {
    // More clips than cells.
    expect(cli(red, green, blue, "--grid", "--cols", "1", "--rows", "1").exitCode).toBe(2);
    // Empty cells without --pad (three clips in a 2x2 wall).
    expect(cli(red, green, blue, "--grid", "--cols", "2").exitCode).toBe(2);
    // A missing file and an audio-only file.
    expect(cli(red, "missing.mp4", "--grid", "--cols", "2").exitCode).toBe(2);
    expect(cli(red, red, "--grid", "--cols", "2", tone).exitCode).toBe(2);
    // Bad --cols/--rows/--audio-from.
    expect(cli(red, "--grid", "--cols", "abc").exitCode).toBe(2);
    expect(cli(red, "--grid", "--rows", "0").exitCode).toBe(2);
    expect(cli(red, green, "--grid", "--rows", "1", "--audio-from", "5").exitCode).toBe(2);
  }, 60_000);
});
