/** The --crop script: exact pixel rectangles, centring, the -o override, default output name
 *  and the argument errors around them. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, makeFixture, work } from "./support";
import { probe } from "../src/shared";

const ffmpeg = ffmpegPath!;

let clip: string;
let splitClip: string;

/** The centre pixel (r, g, b) of the first frame of a file. */
async function centrePixel(file: string): Promise<[number, number, number]> {
  const info = await probe(file);
  const out = Bun.spawnSync([ffmpeg, "-y", "-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  const buf = out.stdout;
  const at = (Math.floor(info.height! / 2) * info.width! + Math.floor(info.width! / 2)) * 3;
  return [buf[at]!, buf[at + 1]!, buf[at + 2]!];
}

beforeAll(() => {
  // A plain clip with audio, for dimension and plumbing checks.
  clip = makeFixture("clip.mp4", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=44100",
    "-f", "lavfi", "-i", "color=c=navy:s=1920x1080:d=1:r=10",
    "-filter_complex", "[1:v]format=yuv420p[v];[0:a]anull[a]",
    "-map", "[v]", "-map", "[a]", "-shortest",
  ]);
  // White frame with the left 1200 px painted red: a centred 400 px crop (x=760..1160) is
  // red, while a crop at x=1200 is white.
  splitClip = makeFixture("split.mp4", [
    "-f", "lavfi", "-i", "color=c=white:s=1920x1080:d=1:r=10",
    "-filter_complex", "[0:v]drawbox=x=0:y=0:w=1200:h=1080:color=red:t=fill,format=yuv420p[v]",
    "-f", "lavfi", "-i", "anullsrc=duration=1:sample_rate=44100",
    "-map", "[v]", "-map", "1:a", "-shortest",
  ]);
});

describe("crop", () => {
  test("--x/--y/--width/--height produce the exact dimensions", async () => {
    const out = cli(clip, "--crop", "--x", "100", "--y", "0", "--width", "1080", "--height", "800", "-o", "exact.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "exact.mp4"));
    expect(info.hasVideo).toBe(true);
    expect(info.width).toBe(1080);
    expect(info.height).toBe(800);
    expect(info.hasAudio).toBe(true); // audio passes through
  }, 60_000);

  test("short flags --w/--h work", async () => {
    const out = cli(clip, "--crop", "--x", "0", "--y", "140", "--w", "1920", "--h", "800", "-o", "wide.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "wide.mp4"));
    expect(info.width).toBe(1920);
    expect(info.height).toBe(800);
  }, 60_000);

  test("centred when --x/--y are omitted", async () => {
    // Centred 400x1080 crop of split.mp4 lands at x=760 (inside the red half).
    const centred = cli(splitClip, "--crop", "--width", "400", "--height", "1080", "-o", "centred.mp4");
    expect(centred.exitCode).toBe(0);
    expect((await probe(path.join(work, "centred.mp4"))).width).toBe(400);
    const [r, , b] = await centrePixel(path.join(work, "centred.mp4"));
    expect(r).toBeGreaterThan(200); // red, not white
    expect(b).toBeLessThan(60);
    // Cropped past the red half, it is white.
    const right = cli(splitClip, "--crop", "--x", "1200", "--width", "720", "--height", "1080", "-o", "right.mp4");
    expect(right.exitCode).toBe(0);
    const [rw, , bw] = await centrePixel(path.join(work, "right.mp4"));
    expect(rw).toBeGreaterThan(200);
    expect(bw).toBeGreaterThan(200);
  }, 60_000);

  test("default output is <stem>_crop<ext> next to the input", async () => {
    const out = cli(clip, "--crop", "--width", "640", "--height", "480");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString().trim()).toBe(path.join(work, "clip_crop.mp4"));
    expect((await probe(path.join(work, "clip_crop.mp4"))).width).toBe(640);
  }, 60_000);

  test("odd dimensions round down to even", async () => {
    const out = cli(clip, "--crop", "--width", "641", "--height", "481", "-o", "odd.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "odd.mp4"));
    expect(info.width).toBe(640);
    expect(info.height).toBe(480);
  }, 60_000);

  test("bad arguments exit 2", () => {
    expect(cli(clip, "--crop").exitCode).toBe(2); // no size at all
    expect(cli(clip, "--crop", "--width", "640").exitCode).toBe(2); // height missing
    expect(cli(clip, "--crop", "--width", "0", "--height", "480").exitCode).toBe(2);
    expect(cli(clip, "--crop", "--width", "64.5", "--height", "480").exitCode).toBe(2);
    expect(cli(clip, "--crop", "--x", "1000", "--y", "0", "--width", "1080", "--height", "800").exitCode).toBe(2); // outside
    expect(cli(clip, "--crop", "--x", "0", "--y", "1000", "--width", "640", "--height", "480").exitCode).toBe(2);
    expect(cli(clip, "--crop", "--x", "-1", "--y", "0", "--width", "640", "--height", "480").exitCode).toBe(2);
    expect(cli(clip, "--crop", "--width", "2000", "--height", "1000").exitCode).toBe(2); // does not fit
    expect(cli("missing.mp4", "--crop", "--width", "640", "--height", "480").exitCode).toBe(2);
  }, 60_000);
});