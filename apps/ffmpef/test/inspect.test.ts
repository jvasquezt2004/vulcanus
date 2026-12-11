/** The scripts that look at and assemble clips: --probe, --frames, --contact-sheet, --concat,
 *  --fade, still images through --fit, and per-script help. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { cli, ffmpeg, makeFixture, peaks, resolved, work } from "./support";
import { probe } from "../src/shared";
import { parseReport } from "../inspect/probe";
import { clockLabel, parseClock } from "../inspect/frames";

let clip: string;
let rotated: string;
let silent: string;
let interlaced: string;
let still: string;

/** Mean luma (0-255) of one decoded frame at `at` seconds. */
function luma(file: string, at: number): number {
  const out = Bun.spawnSync([ffmpeg, "-ss", String(at), "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]);
  const buf = out.stdout;
  let sum = 0;
  for (const byte of buf) sum += byte;
  return sum / buf.length;
}

beforeAll(() => {
  clip = makeFixture("clip.mp4", [
    "-f", "lavfi", "-i", "testsrc2=s=320x240:r=25:d=4",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=4:sample_rate=48000",
    "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest",
  ]);
  // A phone clip: stored 320x180, tagged to display rotated a quarter turn (180x320).
  const plain = makeFixture("plain_phone.mp4", [
    "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2",
    "-f", "lavfi", "-i", "sine=frequency=660:duration=2:sample_rate=44100",
    "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest",
  ]);
  rotated = path.join(work, "phone.mov");
  const tagged = Bun.spawnSync([ffmpeg, "-y", "-display_rotation", "90", "-i", plain, "-c", "copy", rotated]);
  if (tagged.exitCode !== 0) throw new Error(tagged.stderr.toString().slice(-300));
  silent = makeFixture("silent.mp4", [
    "-f", "lavfi", "-i", "color=c=white:s=640x360:r=30:d=2",
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
  ]);
  interlaced = makeFixture("interlaced_probe.mp4", [
    "-f", "lavfi", "-i", "testsrc2=s=320x240:r=50:d=1",
    "-vf", "interlace=lowpass=off,format=yuv420p", "-c:v", "libx264", "-flags", "+ildct+ilme", "-x264opts", "tff=1",
  ]);
  still = makeFixture("still.png", ["-f", "lavfi", "-i", "testsrc2=s=641x401:d=1", "-frames:v", "1"]);
});

describe("probe", () => {
  test("reports the container, the streams and the display size of a rotated clip", () => {
    const out = cli(rotated, "--probe");
    expect(out.exitCode).toBe(0);
    const info = JSON.parse(out.stdout.toString());
    expect(info.duration).toBeCloseTo(2, 0);
    const video = info.video[0];
    expect([video.width, video.height]).toEqual([320, 180]);
    expect([video.display_width, video.display_height]).toEqual([180, 320]);
    expect([90, 270]).toContain(video.rotation);
    expect(video.hdr).toBeNull();
    expect(info.audio[0]).toMatchObject({ codec: "aac", sample_rate: 44100, layout: "mono", channels: 1 });
  });

  test("--interlace adds the idet verdict; the declared field order is reported", () => {
    const out = cli(interlaced, "--probe", "--interlace");
    expect(out.exitCode).toBe(0);
    const info = JSON.parse(out.stdout.toString());
    expect(info.video[0].field_order).toBe("tff");
    expect(info.interlace.verdict).toBe("interlaced");
  }, 60_000);

  test("parses HDR, 5.1(side) and languages from an ffmpeg report", () => {
    const report = [
      "Input #0, matroska,webm, from 'x.mkv':",
      "  Duration: 00:02:45.92, start: 0.000000, bitrate: 28062 kb/s",
      "  Stream #0:0(eng): Video: vp9 (Profile 2), yuv420p10le(tv, bt2020nc/bt2020/smpte2084), 3840x2160, SAR 1:1 DAR 16:9, 60 fps, 60 tbr, 1k tbn (default)",
      "  Stream #0:1(spa): Audio: eac3, 48000 Hz, 5.1(side), fltp, 384 kb/s (default)",
      "  Stream #0:2(eng): Subtitle: subrip",
    ].join("\n");
    fs.writeFileSync(path.join(work, "x.mkv"), "");
    const info = parseReport(path.join(work, "x.mkv"), report);
    expect(info.duration).toBeCloseTo(165.92, 2);
    expect(info.video[0]).toMatchObject({ codec: "vp9", profile: "Profile 2", bit_depth: 10, hdr: "pq", fps: 60, language: "eng" });
    expect(info.video[0].color).toEqual({ range: "tv", matrix: "bt2020nc", primaries: "bt2020", transfer: "smpte2084" });
    expect(info.audio[0]).toMatchObject({ layout: "5.1(side)", channels: 6, relabelled_as: "5.1", language: "spa", bitrate_kbps: 384 });
    expect(info.subtitles[0]).toMatchObject({ codec: "subrip", language: "eng" });
  });

  test("an unreadable file exits 2", () => {
    fs.writeFileSync(path.join(work, "junk.mp4"), "not a video");
    expect(cli(path.join(work, "junk.mp4"), "--probe").exitCode).toBe(2);
  });
});

describe("frames", () => {
  test("clock times parse and print both ways", () => {
    expect(parseClock("1:02:03.5", "at")).toBeCloseTo(3723.5, 5);
    expect(clockLabel(83.4)).toBe("1:23.4");
    expect(clockLabel(3723)).toBe("1:02:03");
  });

  test("--count spreads frames over the clip; rotation is applied", async () => {
    const out = cli(rotated, "--frames", "--count", "3");
    expect(out.exitCode).toBe(0);
    const files = out.stdout.toString().trim().split("\n").map(resolved);
    expect(files).toHaveLength(3);
    for (const file of files) expect(fs.existsSync(file)).toBe(true);
    expect(path.dirname(files[0]!)).toBe(path.join(work, "phone_frames"));
    const frame = await probe(files[0]!);
    expect([frame.width, frame.height]).toEqual([180, 320]); // as a player shows it
  }, 60_000);

  test("--at and --every pick the times; a time past the end exits 2", () => {
    const at = cli(clip, "--frames", "--at", "0.5,0:02", "--format", "png", "-o", "picked");
    expect(at.exitCode).toBe(0);
    expect(at.stdout.toString().trim().split("\n")).toHaveLength(2);
    const every = cli(clip, "--frames", "--every", "1", "-o", "every");
    expect(every.stdout.toString().trim().split("\n")).toHaveLength(4);
    expect(cli(clip, "--frames", "--at", "9").exitCode).toBe(2);
    expect(cli(clip, "--frames", "--at", "1", "--count", "2").exitCode).toBe(2);
  }, 60_000);
});

describe("contact-sheet", () => {
  test("tiles cols x rows frames into one image of the requested width", async () => {
    const out = cli(clip, "--contact-sheet", "--cols", "3", "--rows", "2", "--width", "960");
    expect(out.exitCode).toBe(0);
    const sheet = resolved(out.stdout.toString().trim());
    expect(sheet).toBe(path.join(work, "clip_contact.jpg"));
    const info = await probe(sheet);
    expect(info.width).toBeGreaterThan(900);
    expect(info.width).toBeLessThanOrEqual(960);
  }, 60_000);
});

describe("concat", () => {
  test("joins clips of different sizes, rates and audio into one frame and 48 kHz stereo", async () => {
    const out = cli(clip, rotated, silent, "--concat");
    expect(out.exitCode).toBe(0);
    const joined = resolved(out.stdout.toString().trim());
    expect(joined).toBe(path.join(work, "clip_concat.mp4"));
    const info = await probe(joined);
    expect([info.width, info.height]).toEqual([320, 240]);
    expect(info.fps).toBe(25);
    expect(info.layout).toBe("stereo");
    expect(info.sampleRate).toBe(48000);
    expect(info.duration!).toBeCloseTo(8, 0);
    expect(luma(joined, 7)).toBeGreaterThan(150); // the white clip at the end (letterboxed: 16:9 in 4:3)
  }, 120_000);

  test("--crossfade overlaps neighbours", async () => {
    const out = cli(clip, silent, "--concat", "--crossfade", "0.5", "-o", "xfade.mp4");
    expect(out.exitCode).toBe(0);
    expect((await probe(path.join(work, "xfade.mp4"))).duration!).toBeCloseTo(5.5, 0);
  }, 120_000);

  test("one file or a crossfade longer than a clip exits 2", () => {
    expect(cli(clip, "--concat").exitCode).toBe(2);
    expect(cli(clip, silent, "--concat", "--crossfade", "1.5").exitCode).toBe(2);
  });
});

describe("fade", () => {
  test("fades the picture from black and the sound from silence", () => {
    const out = cli(clip, "--fade-in", "1", "--fade-out", "1", "-o", "faded.mp4");
    expect(out.exitCode).toBe(0);
    const faded = path.join(work, "faded.mp4");
    expect(luma(faded, 0)).toBeLessThan(20);
    expect(luma(faded, 2)).toBeGreaterThan(40);
    const head = path.join(work, "faded_head.wav");
    Bun.spawnSync([ffmpeg, "-y", "-i", faded, "-t", "0.1", head]);
    expect(peaks(head).sample).toBeLessThan(-30);
  }, 60_000);

  test("--fill white fades to white; no fade length exits 2", () => {
    const out = cli(silent, "--fade", "--fade-out", "1", "--fill", "white", "-o", "white.mp4");
    expect(out.exitCode).toBe(0);
    expect(cli(clip, "--fade").exitCode).toBe(2);
    expect(cli(clip, "--fade-in", "3", "--fade-out", "3").exitCode).toBe(2); // longer than the clip
  }, 60_000);
});

describe("fit (still images)", () => {
  test("a still becomes a clip of --duration seconds with even sides", async () => {
    const out = cli(still, "--fit", "--duration", "2", "--zoom", "in", "--zoom-amount", "1.3");
    expect(out.exitCode).toBe(0);
    const result = resolved(out.stdout.toString().trim());
    expect(result).toBe(path.join(work, "still_fit.mp4"));
    const info = await probe(result);
    expect(info.duration!).toBeCloseTo(2, 1);
    expect(info.width! % 2).toBe(0);
    expect(info.height! % 2).toBe(0);
    expect(info.fps).toBe(30);
  }, 60_000);
});

describe("help", () => {
  test("`--<script> --help` and `help <script>` print that script's options", () => {
    for (const args of [["--deinterlace", "--help"], ["help", "deinterlace"], [clip, "--deinterlace", "-h"]]) {
      const out = cli(...args);
      expect(out.exitCode).toBe(0);
      expect(out.stdout.toString()).toContain("Usage: ffmpef <file> --deinterlace");
      expect(out.stdout.toString()).toContain("--mode bob|field");
    }
    expect(cli("--help").stdout.toString()).toContain("Scripts:");
  });
});
