/** The --color script: HDR->SDR, LUTs with strength, metadata retag/strip-dovi, corrections,
 *  legalize, keep-alpha and the argument errors around them. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, makeFixture, work } from "./support";
import { probe } from "../src/shared";

const ffmpeg = ffmpegPath!;

let sdr: string;
let pq: string;
let alpha: string;
let identityCube: string;

/** Run ffmpeg -i and return its stderr (stream info). */
function streamInfo(file: string): string {
  return Bun.spawnSync([ffmpeg, "-i", file]).stderr.toString();
}

/** The alpha bytes of one decoded frame. */
function alphaBytes(file: string): Buffer {
  const out = Bun.spawnSync([ffmpeg, "-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  const buf = out.stdout;
  const alpha = Buffer.alloc(buf.length / 4);
  for (let i = 0; i < buf.length / 4; i++) alpha[i] = buf[i * 4 + 3]!;
  return alpha;
}

/** Mean luma of one frame (corrections should move it). */
function meanLuma(file: string, at = 0.2): number {
  const out = Bun.spawnSync([ffmpeg, "-y", "-ss", String(at), "-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  const buf = out.stdout;
  let sum = 0;
  for (const byte of buf) sum += byte;
  return sum / buf.length;
}

/** The (primaries, transfer, matrix) values of every colr/nclx atom in a file. */
function colrAtoms(file: string): number[][] {
  const buf = fs.readFileSync(file);
  const out: number[][] = [];
  for (let i = 0; i + 13 < buf.length; i++) {
    if (buf.toString("latin1", i, i + 8) === "colrnclx") {
      out.push([buf.readUInt16BE(i + 8), buf.readUInt16BE(i + 10), buf.readUInt16BE(i + 12)]);
    }
  }
  return out;
}

beforeAll(() => {
  sdr = makeFixture("sdr.mp4", ["-f", "lavfi", "-i", "color=c=0x404040:s=128x96:d=1:r=10"]);
  pq = makeFixture("pq.mp4", [
    "-f", "lavfi", "-i", "color=c=red:s=128x96:d=1:r=10",
    "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020_ncl",
    "-c:v", "libx264", "-pix_fmt", "yuv420p10le",
  ]);
  // A 50%-alpha red frame as ProRes 4444 (the real-world logo_4444.mov case): raw RGBA -> png -> prores.
  const raw = path.join(work, "raw.rgba");
  const buf = Buffer.alloc(64 * 64 * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = 255;
    buf[i + 1] = 0;
    buf[i + 2] = 0;
    buf[i + 3] = 128;
  }
  fs.writeFileSync(raw, buf);
  const png = path.join(work, "logo.png");
  const pngOut = Bun.spawnSync([ffmpeg, "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", "64x64", "-i", raw, "-frames:v", "1", png]);
  if (pngOut.exitCode !== 0) throw new Error("logo.png failed");
  alpha = makeFixture("alpha.mov", ["-loop", "1", "-i", png, "-t", "1", "-r", "10", "-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le"]);
  identityCube = path.join(work, "identity.cube");
  // A 2x2x2 identity LUT (rows in BGR order).
  fs.writeFileSync(
    identityCube,
    "TITLE \"identity\"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n0 0 1\n1 1 0\n1 0 1\n0 1 1\n1 1 1\n",
  );
});

describe("color", () => {
  test("--to-sdr tone-maps a PQ clip to BT.709", async () => {
    const out = cli(pq, "--color", "--to-sdr");
    expect(out.exitCode).toBe(0);
    const file = path.join(work, "pq_color.mp4");
    const info = await probe(file);
    expect(info.hasVideo).toBe(true);
    const tags = streamInfo(file);
    expect(tags).toContain("bt709");
    expect(tags).not.toContain("smpte2084");
  }, 60_000);

  test("--to-sdr --tonemap mobius --peak runs", async () => {
    const out = cli(pq, "--color", "--to-sdr", "--tonemap", "mobius", "--peak", "1000", "-o", "mobius.mp4");
    expect(out.exitCode).toBe(0);
    expect((await probe(path.join(work, "mobius.mp4"))).hasVideo).toBe(true);
  }, 60_000);

  test("--lut applies a .cube file, --lut-strength blends it back", async () => {
    const full = cli(sdr, "--color", "--lut", identityCube, "-o", "luted.mp4");
    expect(full.exitCode).toBe(0);
    const half = cli(sdr, "--color", "--lut", identityCube, "--lut-strength", "0.6", "-o", "half.mp4");
    expect(half.exitCode).toBe(0);
    for (const file of ["luted.mp4", "half.mp4"]) {
      const info = await probe(path.join(work, file));
      expect(info.hasVideo).toBe(true);
      expect(info.pixFmt).toBe((await probe(sdr)).pixFmt); // lut3d's RGB frame goes back to the source format
    }
    // ...so the LUT output goes straight into an H.264 high-profile delivery preset.
    expect(cli(path.join(work, "luted.mp4"), "--export", "--preset", "youtube", "-o", "luted_youtube.mp4").exitCode).toBe(0);
  }, 60_000);

  test("--retag bt709 rewrites the container color tags with a stream copy", async () => {
    const tagged = makeFixture("wrongtags.mp4", [
      "-f", "lavfi", "-i", "color=c=navy:s=64x64:d=0.5:r=10",
      "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020_ncl",
    ]);
    expect(colrAtoms(tagged)[0]).toEqual([9, 16, 9]); // bt2020 / PQ / bt2020nc
    const out = cli(tagged, "--color", "--retag", "bt709");
    expect(out.exitCode).toBe(0);
    // Stream copy: the container colr atom is rewritten to bt709/bt709/bt709.
    expect(colrAtoms(path.join(work, "wrongtags_color.mp4"))).toEqual([[1, 1, 1]]);
    expect(streamInfo(path.join(work, "wrongtags_color.mp4"))).toContain("h264"); // copied, not re-encoded
  }, 60_000);

  test("--strip-dovi remuxes a clip (no DV tracks to drop here)", async () => {
    const out = cli(sdr, "--color", "--strip-dovi");
    expect(out.exitCode).toBe(0);
    expect((await probe(path.join(work, "sdr_color.mp4"))).hasVideo).toBe(true);
  }, 60_000);

  test("--correct applies exposure, contrast, temperature and tint in one encode", async () => {
    const out = cli(
      sdr, "--color", "--correct",
      "--exposure", "1", "--contrast", "1.1", "--saturation", "1.05", "--temperature", "5600", "--tint", "-0.05",
      "-o", "graded.mp4",
    );
    expect(out.exitCode).toBe(0);
    const file = path.join(work, "graded.mp4");
    expect(meanLuma(file)).toBeGreaterThan(meanLuma(sdr)); // +1 EV is brighter
  }, 60_000);

  test("--correct with gamma/lift/gain and levels/curves runs", async () => {
    const threeWay = cli(sdr, "--color", "--correct", "--gamma", "1.2", "--lift", "0.04", "--gain", "-0.03", "-o", "threeway.mp4");
    expect(threeWay.exitCode).toBe(0);
    const levels = cli(sdr, "--color", "--correct", "--levels-in-black", "16", "--levels-in-white", "235", "--curves", "medium_contrast", "-o", "levels.mp4");
    expect(levels.exitCode).toBe(0);
  }, 60_000);

  test("--legalize clamps; bt709 also retags", async () => {
    const r103 = cli(sdr, "--color", "--correct", "--legalize", "ebu-r103", "-o", "r103.mp4");
    expect(r103.exitCode).toBe(0);
    const bt = cli(sdr, "--color", "--legalize", "bt709", "-o", "legal.mp4");
    expect(bt.exitCode).toBe(0);
    expect(streamInfo(path.join(work, "legal.mp4"))).toContain("bt709");
  }, 60_000);

  test("--keep-alpha grades over ProRes 4444 and keeps the alpha", async () => {
    const out = cli(alpha, "--color", "--correct", "--exposure", "0.3", "--keep-alpha", "-o", "logo_graded.mov");
    expect(out.exitCode).toBe(0);
    const file = path.join(work, "logo_graded.mov");
    expect(streamInfo(file)).toContain("prores");
    const alphaFrame = alphaBytes(file);
    expect(alphaFrame.length).toBeGreaterThan(0);
    expect(alphaFrame.every((byte) => byte < 250)).toBe(true); // the 50% alpha survived
  }, 60_000);

  test("bad arguments exit 2", () => {
    expect(cli(sdr, "--color").exitCode).toBe(2); // nothing to do
    expect(cli(sdr, "--color", "--tonemap", "mobius").exitCode).toBe(2); // needs --to-sdr
    expect(cli(sdr, "--color", "--exposure", "1").exitCode).toBe(2); // needs --correct
    expect(cli(sdr, "--color", "--retag", "bt709", "--correct").exitCode).toBe(2); // metadata vs pixels
    expect(cli(sdr, "--color", "--retag", "bt2020").exitCode).toBe(2); // not retaggable
    expect(cli(sdr, "--color", "--to-sdr", "--lut", identityCube).exitCode).toBe(2); // exclusive
    expect(cli(sdr, "--color", "--lut", "missing.cube").exitCode).toBe(2);
    expect(cli(sdr, "--color", "--lut", identityCube, "--lut-strength", "2").exitCode).toBe(2); // out of range... (strength check)
    expect(cli(sdr, "--color", "--correct", "--levels-in-black", "16").exitCode).toBe(2); // needs the white too
    expect(cli(sdr, "--color", "--correct", "--curves", "rainbow").exitCode).toBe(2);
    expect(cli(sdr, "--color", "--correct", "--legalize", "vhs").exitCode).toBe(2);
    expect(cli(sdr, "--color", "--correct", "--keep-alpha", "-o", "x.mp4").exitCode).toBe(2); // prores needs mov/mkv
  }, 60_000);
});