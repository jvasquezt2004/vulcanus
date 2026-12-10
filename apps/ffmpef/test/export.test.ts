/** The --export script: --list, the delivery presets (dimensions, faststart, fit modes,
 *  loudness), the masters (prores, DNxHR, h265, copy, gif), the alpha masters with their
 *  read-back, key-fill, the HDR guard and the argument errors. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, makeFixture, work } from "./support";
import { probe } from "../src/shared";

const ffmpeg = ffmpegPath!;

let base: string;
let white: string;
let hdr: string;
let alpha: string;
let long: string;

/** The first pixel (r, g, b) of the first frame. */
function firstPixel(file: string): [number, number, number] {
  const out = Bun.spawnSync([ffmpeg, "-y", "-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  return [out.stdout[0]!, out.stdout[1]!, out.stdout[2]!];
}

/** The lowest alpha byte of the first frame (255 when fully opaque). VP9 needs the libvpx-vp9
 *  decoder: the native vp9 decoder silently drops the WebM alpha side data. */
function minAlpha(file: string, decoder?: string): number {
  const args = [ffmpeg, "-y"];
  if (decoder !== undefined) args.push("-c:v", decoder);
  args.push("-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1");
  const out = Bun.spawnSync(args);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  const buf = out.stdout;
  let min = 255;
  for (let i = 3; i < buf.length; i += 4) if (buf[i]! < min) min = buf[i]!;
  return min;
}

/** The `ffmpeg -i` stream info of a file. */
function streamInfo(file: string): string {
  return Bun.spawnSync([ffmpeg, "-i", file]).stderr.toString();
}

/** Whether an mp4 is faststart (the moov atom precedes the mdat). */
function isFaststart(file: string): boolean {
  const buf = fs.readFileSync(file);
  const moov = buf.indexOf("moov");
  const mdat = buf.indexOf("mdat");
  return moov >= 0 && (mdat < 0 || moov < mdat);
}

beforeAll(() => {
  base = makeFixture("base.mp4", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=48000",
    "-f", "lavfi", "-i", "color=c=navy:s=640x360:d=1:r=25",
    "-filter_complex", "[1:v]format=yuv420p[v];[0:a]volume=0.8[a]",
    "-map", "[v]", "-map", "[a]", "-shortest",
  ]);
  white = makeFixture("white.mp4", [
    "-f", "lavfi", "-i", "color=c=white:s=640x360:d=1:r=25",
  ]);
  hdr = makeFixture("hdr.mp4", [
    "-f", "lavfi", "-i", "color=c=red:s=320x240:d=0.5:r=10",
    "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020_ncl",
    "-c:v", "libx264", "-pix_fmt", "yuv420p10le",
  ]);
  // A 50%-alpha red frame as ProRes 4444 (an alpha source for the alpha masters): the
  // color source does not carry alpha, so build a raw RGBA frame -> png -> loop -> prores.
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
  alpha = makeFixture("alpha.mov", [
    "-loop", "1", "-i", png, "-t", "1", "-r", "25",
    "-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le",
  ]);
  // 100 s of tiny video, past the reels/x maxima.
  long = makeFixture("long.mp4", [
    "-f", "lavfi", "-i", "color=c=navy:s=64x64:d=100:r=5",
  ]);
});

describe("export --list", () => {
  test("lists every preset", () => {
    const out = cli("--export", "--list");
    expect(out.exitCode).toBe(0);
    const text = out.stdout.toString();
    for (const name of ["youtube", "youtube4k", "reels", "tiktok", "shorts", "linkedin", "facebook", "x", "youtube-hdr", "youtube-av1", "prores", "dnxhr-lb", "dnxhr-sq", "dnxhr-hq", "dnxhr-hqx", "dnxhr-444", "key-fill", "prores4444", "prores4444xq", "qtrle", "vp9-alpha", "hap-alpha", "png-sequence", "h265", "gif", "copy"]) {
      expect(text).toContain(name);
    }
    expect(text).toContain("--fit");
  });
});

describe("export delivery presets", () => {
  test("youtube: 1080p, 48 kHz AAC, faststart", async () => {
    const out = cli(base, "--export", "--preset", "youtube", "-o", "yt.mp4");
    expect(out.exitCode).toBe(0);
    const file = path.join(work, "yt.mp4");
    const info = await probe(file);
    expect(info.width).toBe(1920);
    expect(info.height).toBe(1080);
    expect(info.sampleRate).toBe(48000);
    expect(isFaststart(file)).toBe(true);
  }, 120_000);

  test("--fit fit letterboxes, --fit crop fills", async () => {
    // A 16:9 white source into 9:16: fit pads top/bottom with black, crop keeps white corners.
    const fitted = cli(white, "--export", "--preset", "reels", "-o", "fit.mp4");
    expect(fitted.exitCode).toBe(0);
    expect((await probe(path.join(work, "fit.mp4"))).width).toBe(1080);
    const [r] = firstPixel(path.join(work, "fit.mp4"));
    expect(r).toBeLessThan(40); // the pad bar

    const cropped = cli(white, "--export", "--preset", "reels", "--fit", "crop", "-o", "crop.mp4");
    expect(cropped.exitCode).toBe(0);
    expect(firstPixel(path.join(work, "crop.mp4"))[0]!).toBeGreaterThan(200);
  }, 120_000);

  test("the vertical/square/landscape presets hit their frames", async () => {
    for (const [preset, width, height] of [
      ["tiktok", 1080, 1920],
      ["shorts", 1080, 1920],
      ["linkedin", 1080, 1080],
      ["facebook", 1920, 1080],
      ["x", 1280, 720],
      ["youtube4k", 3840, 2160],
    ] as const) {
      const out = cli(base, "--export", "--preset", preset, "-o", `${preset}.mp4`);
      expect(out.exitCode).toBe(0);
      const info = await probe(path.join(work, `${preset}.mp4`));
      expect(info.width).toBe(width);
      expect(info.height).toBe(height);
    }
  }, 300_000);

  test("max duration is refused (reels: 90 s)", () => {
    expect(cli(long, "--export", "--preset", "reels").exitCode).toBe(2);
  }, 60_000);

  test("youtube-av1 encodes AV1", async () => {
    const out = cli(base, "--export", "--preset", "youtube-av1", "-o", "av1.mp4");
    expect(out.exitCode).toBe(0);
    expect(streamInfo(path.join(work, "av1.mp4"))).toMatch(/av1|svt/i);
  }, 120_000);

  test("youtube-hdr refuses SDR and keeps HDR tags", async () => {
    expect(cli(base, "--export", "--preset", "youtube-hdr").exitCode).toBe(2);
    const out = cli(hdr, "--export", "--preset", "youtube-hdr", "-o", "hdr_out.mp4");
    expect(out.exitCode).toBe(0);
    expect(streamInfo(path.join(work, "hdr_out.mp4"))).toContain("bt2020");
  }, 120_000);

  test("--no-normalize reports the loudness and delivers as is", async () => {
    const out = cli(base, "--export", "--preset", "facebook", "--no-normalize", "-o", "fb.mp4");
    expect(out.exitCode).toBe(0);
    expect(out.stderr.toString()).toContain("loudness:");
    expect(out.stderr.toString()).toContain("LUFS");
  }, 120_000);

  test("normalization runs by default", async () => {
    const out = cli(base, "--export", "--preset", "youtube", "-o", "norm.mp4");
    expect(out.exitCode).toBe(0);
    expect((await probe(path.join(work, "norm.mp4"))).hasAudio).toBe(true);
  }, 120_000);
});

describe("export masters", () => {
  test("prores: 422 HQ .mov with PCM audio", async () => {
    const out = cli(base, "--export", "--preset", "prores");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString().trim()).toBe(path.join(work, "base_export_prores.mov"));
    const info = streamInfo(path.join(work, "base_export_prores.mov"));
    expect(info).toContain("prores");
    expect(info).toContain("pcm");
  }, 120_000);

  test("dnxhr-hq: DNxHR .mov", async () => {
    const out = cli(base, "--export", "--preset", "dnxhr-hq", "-o", "dnx.mov");
    expect(out.exitCode).toBe(0);
    expect(streamInfo(path.join(work, "dnx.mov"))).toContain("dnxhd");
  }, 120_000);

  test("h265: HEVC with the hvc1 tag", async () => {
    const out = cli(base, "--export", "--preset", "h265", "-o", "h265.mp4");
    expect(out.exitCode).toBe(0);
    expect(streamInfo(path.join(work, "h265.mp4"))).toContain("hvc1");
  }, 120_000);

  test("copy: stream copy keeps the source codec", async () => {
    const out = cli(base, "--export", "--preset", "copy", "-o", "delivered.mp4");
    expect(out.exitCode).toBe(0);
    const info = streamInfo(path.join(work, "delivered.mp4"));
    expect(info).toContain("h264");
    expect((await probe(path.join(work, "delivered.mp4"))).width).toBe(640);
  }, 60_000);

  test("gif: 480 px wide at 12 fps", async () => {
    const out = cli(base, "--export", "--preset", "gif", "-o", "prev.gif");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "prev.gif"));
    expect(info.width).toBe(480);
    expect(info.height).toBe(270);
  }, 120_000);
});

describe("export alpha masters", () => {
  test("prores4444/qtrle/vp9-alpha/hap-alpha keep the alpha (read back)", async () => {
    const ext: Record<string, string> = { prores4444: ".mov", qtrle: ".mov", "vp9-alpha": ".webm", "hap-alpha": ".mov" };
    for (const preset of Object.keys(ext)) {
      const out = cli(alpha, "--export", "--preset", preset, "-o", `a_${preset}${ext[preset]}`);
      expect(out.exitCode).toBe(0);
      const file = path.join(work, `a_${preset}${ext[preset]}`);
      expect(fs.existsSync(file)).toBe(true);
      expect(minAlpha(file, preset === "vp9-alpha" ? "libvpx-vp9" : undefined)).toBeLessThan(250);
    }
  }, 300_000);

  test("an SDR/RGB source without alpha is refused", () => {
    expect(cli(base, "--export", "--preset", "prores4444").exitCode).toBe(2);
    expect(cli(base, "--export", "--preset", "png-sequence").exitCode).toBe(2);
  }, 60_000);

  test("--alpha-mode premultiplied runs", async () => {
    const out = cli(alpha, "--export", "--preset", "prores4444", "--alpha-mode", "premultiplied", "-o", "pre.mov");
    expect(out.exitCode).toBe(0);
    expect(minAlpha(path.join(work, "pre.mov"))).toBeLessThan(250);
  }, 120_000);

  test("png-sequence writes numbered PNGs and a manifest", async () => {
    const dir = path.join(work, "frames");
    const out = cli(alpha, "--export", "--preset", "png-sequence", "-o", dir);
    expect(out.exitCode).toBe(0);
    expect(fs.existsSync(path.join(dir, "frame_0001.png"))).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    expect(manifest.frames).toBe(25);
    expect(manifest.width).toBe(64);
    expect(manifest.alpha).toBe(true);
    expect(minAlpha(path.join(dir, "frame_0001.png"))).toBeLessThan(250);
  }, 120_000);

  test("key-fill writes the fill and the key", async () => {
    const out = cli(alpha, "--export", "--preset", "key-fill", "-o", "pair.mov");
    expect(out.exitCode).toBe(0);
    expect(fs.existsSync(path.join(work, "pair.mov"))).toBe(true);
    expect(fs.existsSync(path.join(work, "pair_key.mov"))).toBe(true);
    // The key decodes (a matte in luma).
    const info = await probe(path.join(work, "pair_key.mov"));
    expect(info.hasVideo).toBe(true);
  }, 120_000);
});

describe("export errors", () => {
  test("bad arguments exit 2", () => {
    expect(cli(base, "--export").exitCode).toBe(2); // no preset
    expect(cli(base, "--export", "--preset", "vhs").exitCode).toBe(2); // unknown preset
    expect(cli(base, "--export", "--preset", "prores", "--fit", "crop").exitCode).toBe(2); // no target
    expect(cli(base, "--export", "--preset", "youtube", "--fit", "weave").exitCode).toBe(2);
    expect(cli(base, "--export", "--preset", "youtube", "--alpha-mode", "straight").exitCode).toBe(2); // not an alpha preset
    expect(cli(base, "--export", "--preset", "prores4444", "--alpha-mode", "diagonal").exitCode).toBe(2);
    expect(cli("missing.mp4", "--export", "--preset", "youtube").exitCode).toBe(2);
    expect(cli("--export").exitCode).toBe(2); // no input, no --list
  }, 120_000);
});