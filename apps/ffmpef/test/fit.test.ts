/** The --fit script: duration trim/speed, aspect/width/height frames, the pad/crop/blur/
 *  stretch modes (with pixel checks on a red/white split clip), --rect, --rotate, --flip,
 *  --zoom, --crop-path subject following and the argument errors. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, makeFixture, work } from "./support";
import { probe } from "../src/shared";

const ffmpeg = ffmpegPath!;

let base: string;
let split: string;

/** The pixel (r, g, b) at (x, y) of the frame at time t. */
async function pixelAt(file: string, t: number, x: number, y: number): Promise<[number, number, number]> {
  const info = await probe(file);
  const out = Bun.spawnSync([ffmpeg, "-y", "-ss", String(t), "-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  const at = (y * info.width! + x) * 3;
  return [out.stdout[at]!, out.stdout[at + 1]!, out.stdout[at + 2]!];
}

/** Whether a pixel is red (the split clip's left half). */
function isRed([r, g, b]: [number, number, number]): boolean {
  return r > 180 && g < 90 && b < 90;
}

/** Whether a pixel is white. */
function isWhite([r, g, b]: [number, number, number]): boolean {
  return r > 180 && g > 180 && b > 180;
}

/** Whether a pixel is black. */
function isBlack([r, g, b]: [number, number, number]): boolean {
  return r < 40 && g < 40 && b < 40;
}

beforeAll(() => {
  base = makeFixture("base.mp4", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=4:sample_rate=48000",
    "-f", "lavfi", "-i", "color=c=navy:s=640x360:d=4:r=25",
    "-filter_complex", "[1:v]format=yuv420p[v];[0:a]volume=0.8[a]",
    "-map", "[v]", "-map", "[a]", "-shortest",
  ]);
  // White with the left 1200 px red: centre is red, the right quarter is white.
  split = makeFixture("split.mp4", [
    "-f", "lavfi", "-i", "color=c=white:s=1920x1080:d=4:r=25",
    "-filter_complex", "[0:v]drawbox=x=0:y=0:w=1200:h=1080:color=red:t=fill,format=yuv420p[v]",
    "-map", "[v]",
  ]);
});

describe("fit duration", () => {
  test("--method trim keeps the first N seconds (stream copy)", async () => {
    const out = cli(base, "--fit", "--duration", "2", "--method", "trim", "-o", "trim.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "trim.mp4"));
    expect(info.duration!).toBeCloseTo(2, 0);
    expect(info.hasAudio).toBe(true);
  }, 60_000);

  test("--method speed retimes the whole clip to exactly N seconds", async () => {
    const out = cli(base, "--fit", "--duration", "2", "--method", "speed", "-o", "speed.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "speed.mp4"));
    expect(info.duration!).toBeCloseTo(2, 1);
    expect(info.hasAudio).toBe(true); // atempo'd audio comes through
  }, 60_000);

  test("speed refuses a slowdown beyond atempo's range", () => {
    expect(cli(base, "--fit", "--duration", "30", "--method", "speed").exitCode).toBe(2);
  }, 60_000);

  test("default output is <stem>_fit<ext>", async () => {
    const out = cli(base, "--fit", "--duration", "1");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString().trim()).toBe(path.join(work, "base_fit.mp4"));
  }, 60_000);
});

describe("fit frame", () => {
  test("--aspect + --width sizes the frame; --fit pad letterboxes", async () => {
    const out = cli(split, "--fit", "--aspect", "9:16", "--fit", "pad", "--width", "1080", "-o", "pad.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "pad.mp4"));
    expect(info.width).toBe(1080);
    expect(info.height).toBe(1920);
    expect(isBlack(await pixelAt(path.join(work, "pad.mp4"), 0, 5, 5))).toBe(true); // the pad bar
  }, 120_000);

  test("--fit crop fills the frame, centred by default", async () => {
    const out = cli(split, "--fit", "--aspect", "9:16", "--fit", "crop", "--width", "1080", "-o", "crop.mp4");
    expect(out.exitCode).toBe(0);
    // The centred crop of the split clip lands on the red half.
    expect(isRed(await pixelAt(path.join(work, "crop.mp4"), 0, 540, 960))).toBe(true);
  }, 120_000);

  test("--crop-x 1 keeps the right edge", async () => {
    const out = cli(split, "--fit", "--aspect", "9:16", "--fit", "crop", "--width", "1080", "--crop-x", "1", "-o", "cropx.mp4");
    expect(out.exitCode).toBe(0);
    expect(isWhite(await pixelAt(path.join(work, "cropx.mp4"), 0, 540, 960))).toBe(true);
  }, 120_000);

  test("--fit blur puts a blurred background behind the fitted frame", async () => {
    const out = cli(split, "--fit", "--aspect", "9:16", "--fit", "blur", "--width", "1080", "-o", "blur.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "blur.mp4"));
    expect(info.width).toBe(1080);
    expect(info.height).toBe(1920);
    // The centre is the sharp foreground (red half); the corner is the blurred background
    // (not the black pad bars).
    expect(isRed(await pixelAt(path.join(work, "blur.mp4"), 0, 540, 960))).toBe(true);
    const corner = await pixelAt(path.join(work, "blur.mp4"), 0, 5, 5);
    expect(corner[0]! + corner[1]! + corner[2]!).toBeGreaterThan(60);
  }, 120_000);

  test("--fit pad --pad-fill blur keeps the bars blurred (not darkened)", async () => {
    const out = cli(split, "--fit", "--aspect", "9:16", "--fit", "pad", "--pad-fill", "blur", "--width", "1080", "-o", "padblur.mp4");
    expect(out.exitCode).toBe(0);
    const corner = await pixelAt(path.join(work, "padblur.mp4"), 0, 5, 5);
    expect(corner[0]! + corner[1]! + corner[2]!).toBeGreaterThan(60);
  }, 120_000);

  test("--height alone keeps the source aspect", async () => {
    const out = cli(base, "--fit", "--height", "180", "-o", "h.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "h.mp4"));
    expect(info.width).toBe(320);
    expect(info.height).toBe(180);
  }, 120_000);

  test("--width/--height give an exact frame", async () => {
    const out = cli(base, "--fit", "--width", "1280", "--height", "720", "-o", "exact.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "exact.mp4"));
    expect(info.width).toBe(1280);
    expect(info.height).toBe(720);
  }, 120_000);

  test("--aspect alone fits the aspect at the source height", async () => {
    const out = cli(split, "--fit", "--aspect", "1:1", "--fit", "crop", "-o", "square.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "square.mp4"));
    expect(info.width).toBe(1080);
    expect(info.height).toBe(1080);
  }, 120_000);

  test("--rect cuts an exact box, no scaling", async () => {
    const out = cli(base, "--fit", "--rect", "320:180:100:50", "-o", "rect.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "rect.mp4"));
    expect(info.width).toBe(320);
    expect(info.height).toBe(180);
  }, 120_000);

  test("--rotate 90 swaps the frame", async () => {
    const out = cli(base, "--fit", "--rotate", "90", "-o", "rot.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "rot.mp4"));
    expect(info.width).toBe(360);
    expect(info.height).toBe(640);
  }, 120_000);

  test("--flip h mirrors", async () => {
    const out = cli(split, "--fit", "--flip", "h", "-o", "flip.mp4");
    expect(out.exitCode).toBe(0);
    // Source x=100 is red; mirrored, the output shows the white right side there.
    expect(isWhite(await pixelAt(path.join(work, "flip.mp4"), 0, 100, 540))).toBe(true);
    expect(isRed(await pixelAt(path.join(work, "flip.mp4"), 0, 1819, 540))).toBe(true);
  }, 120_000);

  test("--zoom in runs and keeps the frame size", async () => {
    const out = cli(base, "--fit", "--zoom", "in", "--zoom-amount", "1.5", "--zoom-start", "1", "--zoom-duration", "1", "-o", "zoom.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "zoom.mp4"));
    expect(info.width).toBe(640);
    expect(info.height).toBe(360);
    expect(info.duration!).toBeCloseTo(4, 0);
  }, 120_000);

  test("--crop-path follows the keys over time", async () => {
    const keys = path.join(work, "reframe.json");
    fs.writeFileSync(keys, JSON.stringify([{ t: 0, x: 0 }, { t: 3, x: 1 }]));
    const out = cli(split, "--fit", "--aspect", "1:1", "--fit", "crop", "--crop-path", keys, "--width", "1080", "-o", "follow.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "follow.mp4"));
    expect(info.width).toBe(1080);
    // At t=0 the crop hugs the left edge (red), by t=3 it has slid to the right edge (white).
    expect(isRed(await pixelAt(path.join(work, "follow.mp4"), 0.5, 540, 540))).toBe(true);
    expect(isWhite(await pixelAt(path.join(work, "follow.mp4"), 3.5, 540, 540))).toBe(true);
  }, 120_000);

  test("--aspect + --fit crop + --duration --method trim combine", async () => {
    const out = cli(split, "--fit", "--aspect", "1:1", "--fit", "crop", "--duration", "1.5", "--method", "trim", "-o", "mixed.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "mixed.mp4"));
    expect(info.width).toBe(1080);
    expect(info.height).toBe(1080);
    expect(info.duration!).toBeCloseTo(1.5, 1);
  }, 120_000);
});

describe("fit errors", () => {
  test("bad arguments exit 2", () => {
    expect(cli(base, "--fit").exitCode).toBe(2); // nothing to do
    expect(cli(base, "--fit", "--duration", "-1").exitCode).toBe(2);
    expect(cli(base, "--fit", "--method", "speed").exitCode).toBe(2); // speed needs a duration
    expect(cli(base, "--fit", "--aspect", "square").exitCode).toBe(2); // not W:H
    expect(cli(base, "--fit", "--pad-fill", "blur", "--fit", "stretch", "--width", "640").exitCode).toBe(2); // needs --fit pad
    expect(cli(base, "--fit", "--crop-x", "1", "--width", "640").exitCode).toBe(2); // needs --fit crop
    expect(cli(split, "--fit", "--fit", "crop", "--width", "640", "--crop-x", "1", "--crop-path", "x.json").exitCode).toBe(2); // exclusive
    expect(cli(base, "--fit", "--rect", "abc").exitCode).toBe(2);
    expect(cli(base, "--fit", "--rect", "100:100:600:0").exitCode).toBe(2); // outside
    expect(cli(base, "--fit", "--rect", "100:100:0:600").exitCode).toBe(2);
    expect(cli(split, "--fit", "--fit", "crop", "--width", "640", "--crop-path", "missing.json").exitCode).toBe(2);
    expect(cli(base, "--fit", "--rotate", "45").exitCode).toBe(2);
    expect(cli(base, "--fit", "--flip", "x").exitCode).toBe(2);
    expect(cli(base, "--fit", "--zoom", "sideways").exitCode).toBe(2);
    expect(cli(base, "--fit", "--zoom", "in", "--zoom-amount", "0.5").exitCode).toBe(2);
    expect(cli(base, "--fit", "--fit", "weave").exitCode).toBe(2);
    expect(cli("missing.mp4", "--fit", "--duration", "1").exitCode).toBe(2);
  }, 120_000);
});