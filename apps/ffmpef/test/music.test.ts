/** --music: the bed loops to the clip's length, ducks under speech and fades out at the end. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { cli, makeFixture, measure, resolved, work } from "./support";
import { probe } from "../src/shared";

// clip: 2 s loud 440 Hz tone (the "voice") + 3 s silence. bed: 4 s quieter 550 Hz tone,
// shorter than the clip so the loop is exercised.
let clip: string;
let bed: string;

beforeAll(() => {
  clip = makeFixture("clip.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100",
    "-f", "lavfi", "-i", "anullsrc=duration=3:sample_rate=44100:channel_layout=mono",
    "-filter_complex", "[0:a]volume=0.9[a];[a][1:a]concat=n=2:v=0:a=1",
    "-ac", "1",
  ]);
  bed = makeFixture("bed.wav", [
    "-f", "lavfi", "-i", "sine=frequency=550:duration=4:sample_rate=44100",
    "-af", "volume=0.5",
    "-ac", "1",
  ]);
});

describe("music", () => {
  test("adds a looping, ducked bed trimmed to the clip and faded out", async () => {
    const out = cli(clip, "--music", bed);
    expect(out.exitCode).toBe(0);
    const result = resolved(out.stdout.toString().trim());
    expect(result).toBe(path.join(work, "clip_music.wav"));
    expect(fs.existsSync(result)).toBe(true);
    const info = await probe(result);
    expect(info.duration!).toBeGreaterThan(4.8);
    expect(info.duration!).toBeLessThan(5.2);
  });

  test("ducks the bed while the clip speaks", () => {
    const ducked = path.join(work, "ducked.wav");
    const plain = path.join(work, "plain.wav");
    expect(cli(clip, "--music", bed, "--music-volume", "0", "--duck", "-o", ducked).exitCode).toBe(0);
    expect(cli(clip, "--music", bed, "--music-volume", "0", "--no-duck", "-o", plain).exitCode).toBe(0);
    // Loud voice window [0.2, 1.8] s: the sidechain compressor must pull the bed down.
    const duckedRms = measure(ducked, "mono", 0.2, 1.8);
    const plainRms = measure(plain, "mono", 0.2, 1.8);
    expect(duckedRms).toBeLessThan(plainRms * 0.95);
  });

  test("the bed fades out at the end by default", () => {
    const faded = path.join(work, "faded.wav");
    const unfaded = path.join(work, "unfaded.wav");
    expect(cli(clip, "--music", bed, "-o", faded).exitCode).toBe(0);
    expect(cli(clip, "--music", bed, "--music-fade-out", "0", "-o", unfaded).exitCode).toBe(0);
    // Last 0.4 s of a 5 s clip: the default 3 s fade has mostly finished, --music-fade-out 0 has none.
    expect(measure(faded, "mono", 4.6, 5.0)).toBeLessThan(measure(unfaded, "mono", 4.6, 5.0) * 0.2);
  });

  test("a missing music file exits 2", () => {
    const out = cli(clip, "--music", "nope.mp3");
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain("not found");
  });

  test("an input without audio exits 2", () => {
    const video = makeFixture("silent.mp4", [
      "-f", "lavfi", "-i", "color=c=black:s=64x64:d=1:r=10",
      "-pix_fmt", "yuv420p",
    ]);
    const out = cli(video, "--music", bed);
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain("no audio");
  });

  test("video is copied through when the output keeps a video container", async () => {
    const video = makeFixture("clipvid.mp4", [
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100",
      "-f", "lavfi", "-i", "color=c=red:s=64x64:d=2:r=10",
      "-filter_complex", "[1:v]format=yuv420p[v];[0:a]anull[a]",
      "-map", "[v]", "-map", "[a]", "-shortest",
    ]);
    const out = cli(video, "--music", bed, "-o", "mix.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "mix.mp4"));
    expect(info.hasVideo).toBe(true);
    expect(info.hasAudio).toBe(true);
  });
});