/** The --redact script: blur / pixelate / delogo over a rectangle for the whole clip,
 *  rectangle bounds, odd-size rounding and audio passthrough. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, makeFixture, resolved, work } from "./support";
import { probe } from "../src/shared";

const ffmpeg = ffmpegPath!;

let scene: string;

/** The mean absolute RGB difference between one decoded frame of two files, over a rectangle. */
function regionDiff(a: string, b: string, rx: number, ry: number, rw: number, rh: number, w: number): number {
  const grab = (file: string) => {
    const out = Bun.spawnSync([ffmpeg, "-y", "-ss", "1", "-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
    if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
    return out.stdout;
  };
  const fa = grab(a);
  const fb = grab(b);
  let sum = 0;
  let n = 0;
  for (let y = ry; y < ry + rh; y++) {
    for (let x = rx; x < rx + rw; x++) {
      const i = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) sum += Math.abs(fa[i + c]! - fb[i + c]!);
      n += 3;
    }
  }
  return sum / n;
}

beforeAll(() => {
  // A static scene: navy with bright boxes, so redaction shows up as a clear frame difference
  // while the rest of the frame stays put. 128x96, with a 440 Hz tone for the audio check.
  scene = makeFixture("scene.mp4", [
    "-f", "lavfi", "-i", "color=c=navy:s=128x96:d=3:r=10",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=44100",
    "-vf",
    "drawbox=x=32:y=24:w=16:h=16:color=white:t=fill," +
      "drawbox=x=48:y=40:w=16:h=16:color=yellow:t=fill," +
      "drawbox=x=64:y=24:w=16:h=16:color=cyan:t=fill",
    "-map", "0:v", "-map", "1:a", "-shortest",
  ]);
});

describe("redact", () => {
  test("blur (the default) hides the rectangle and leaves the rest of the frame", async () => {
    const out = cli(scene, "--redact", "--x", "32", "--y", "24", "--width", "64", "--height", "48");
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    expect(path.basename(file)).toBe("scene_redact.mp4");
    // The redacted region changed; the frame outside it did not (beyond codec noise).
    expect(regionDiff(file, scene, 32, 24, 64, 48, 128)).toBeGreaterThan(10);
    expect(regionDiff(file, scene, 0, 0, 32, 96, 128)).toBeLessThan(8); // left strip, untouched
    expect((await probe(file)).hasAudio).toBe(true); // audio passes through
  }, 60_000);

  test("--mode pixelate flattens the rectangle into blocks", async () => {
    const out = cli(scene, "--redact", "--x", "32", "--y", "24", "--width", "64", "--height", "48", "--mode", "pixelate", "--block-size", "16", "-o", "pix.mp4");
    expect(out.exitCode).toBe(0);
    const file = path.join(work, "pix.mp4");
    expect(regionDiff(file, scene, 32, 24, 64, 48, 128)).toBeGreaterThan(10);
    expect(regionDiff(file, scene, 96, 0, 32, 96, 128)).toBeLessThan(8); // right strip, untouched
  }, 60_000);

  test("--mode delogo interpolates the rectangle", async () => {
    const out = cli(scene, "--redact", "--x", "32", "--y", "24", "--width", "64", "--height", "48", "--mode", "delogo", "-o", "logo.mp4");
    expect(out.exitCode).toBe(0);
    const file = path.join(work, "logo.mp4");
    expect(regionDiff(file, scene, 32, 24, 64, 48, 128)).toBeGreaterThan(10);
    expect(regionDiff(file, scene, 0, 0, 32, 96, 128)).toBeLessThan(8);
  }, 60_000);

  test("odd sizes round down to even and run over the whole clip", async () => {
    const out = cli(scene, "--redact", "--x", "32", "--y", "24", "--width", "63", "--height", "47", "-o", "odd.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(resolved(out.stdout.toString().trim()));
    expect(info.duration).toBeGreaterThanOrEqual(2.8); // the full 3 s clip, redacted throughout
    expect(regionDiff(resolved(out.stdout.toString().trim()), scene, 32, 24, 62, 46, 128)).toBeGreaterThan(10);
  }, 60_000);

  test("bad arguments exit 2", () => {
    expect(cli(scene, "--redact").exitCode).toBe(2); // no --width/--height
    // The rectangle must fit the frame.
    expect(cli(scene, "--redact", "--x", "100", "--y", "24", "--width", "64", "--height", "48").exitCode).toBe(2);
    expect(cli(scene, "--redact", "--x", "0", "--y", "80", "--width", "64", "--height", "48").exitCode).toBe(2);
    expect(cli(scene, "--redact", "--x", "0", "--y", "0", "--width", "0", "--height", "48").exitCode).toBe(2);
    expect(cli(scene, "--redact", "--x", "0", "--y", "0", "--width", "abc", "--height", "48").exitCode).toBe(2);
    expect(cli(scene, "--redact", "--x", "0", "--y", "0", "--width", "64", "--height", "48", "--mode", "smear").exitCode).toBe(2);
    expect(cli(scene, "--redact", "--x", "0", "--y", "0", "--width", "64", "--height", "48", "--radius", "0").exitCode).toBe(2);
    expect(cli("missing.mp4", "--redact", "--width", "64", "--height", "48").exitCode).toBe(2);
  }, 60_000);
});
