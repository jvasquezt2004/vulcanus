/** The --background generator: solid color, two-color gradient and transparent alpha clips,
 *  plus the input-free CLI contract (a generator takes no file; a file before it is an error). */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, resolved, work } from "./support";
import { probe } from "../src/shared";

const ffmpeg = ffmpegPath!;

/** Decode one frame as raw RGBA and return the alpha bytes. */
function alphaBytes(file: string): Buffer {
  const out = Bun.spawnSync([ffmpeg, "-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  const buf = out.stdout;
  const alpha = Buffer.alloc(buf.length / 4);
  for (let i = 0; i < buf.length / 4; i++) alpha[i] = buf[i * 4 + 3]!;
  return alpha;
}

describe("background", () => {
  test("solid color clip", async () => {
    const out = cli("--background", "--duration", "1", "--width", "64", "--height", "64", "--color", "0x101010");
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    expect(file).toBe(path.join(work, "background.mp4"));
    const info = await probe(file);
    expect(info.hasVideo).toBe(true);
    expect(info.duration).toBeGreaterThanOrEqual(0.9);
  }, 30_000);

  test("two-color gradient with angle and --out", async () => {
    const out = cli("--background", "--duration", "1", "--width", "64", "--height", "64",
      "--gradient", "0xff6a00:0x0057ff", "--angle", "45", "-o", "grad.mp4");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString().trim()).toBe("grad.mp4");
    const info = await probe(path.join(work, "grad.mp4"));
    expect(info.hasVideo).toBe(true);
    expect(info.duration).toBeGreaterThanOrEqual(0.9);
  }, 30_000);

  test("transparent clip keeps its alpha channel", async () => {
    const out = cli("--background", "--duration", "1", "--width", "64", "--height", "64", "--transparent", "-o", "canvas.mov");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString().trim()).toBe("canvas.mov");
    const alpha = alphaBytes(path.join(work, "canvas.mov"));
    expect(alpha.length).toBeGreaterThan(0);
    expect(alpha.every((byte) => byte === 0)).toBe(true);
  }, 30_000);

  test("default output name follows the mode", async () => {
    const out = cli("--background", "--duration", "0.1");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString().trim()).toBe("background.mp4");
    expect(fs.existsSync(path.join(work, "background.mp4"))).toBe(true);
  }, 30_000);

  test("bad arguments exit 2", () => {
    expect(cli("--background", "--color", "notacolor").exitCode).toBe(2);
    expect(cli("--background", "--gradient", "0xff6a00").exitCode).toBe(2);
    expect(cli("--background", "--color", "0x101010", "--gradient", "0xff6a00:0x0057ff").exitCode).toBe(2);
    expect(cli("--background", "--width", "63").exitCode).toBe(2);
  }, 30_000);

  test("a generator takes no input file, and a file before it is an error", () => {
    expect(cli("--duration", "1", "--background").exitCode).toBe(2); // flag before the script: treated as file
    fs.writeFileSync(path.join(work, "background.mp4"), "not a video, but the CLI only checks existence");
    const withFile = cli("background.mp4", "--background");
    expect(withFile.exitCode).toBe(2);
    expect(withFile.stderr.toString()).toContain("takes no input file");
  }, 30_000);
});