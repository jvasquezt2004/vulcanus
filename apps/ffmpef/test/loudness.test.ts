/** The --loudness script: two-pass EBU R128 normalisation (--i/--tp/--lra, video passthrough)
 *  and --measure-only reports (loudness, octave bands, stereo width). */
import { describe, expect, test, beforeAll } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { cli, makeFixture, resolved, work } from "./support";
import { probe } from "../src/shared";

let quiet: string;
let wide: string;
let mono: string;
let vid: string;
let silentVid: string;

/** Run the measure-only report and return the parsed integrated loudness in LUFS. */
function report(file: string): { stdout: string; lufs: number } {
  const out = cli(file, "--loudness", "--measure-only");
  expect(out.exitCode).toBe(0);
  const stdout = out.stdout.toString();
  const lufs = Number(/integrated loudness:\s*(-?[\d.]+)\s*LUFS/.exec(stdout)?.[1]);
  expect(Number.isFinite(lufs)).toBe(true);
  return { stdout, lufs };
}

beforeAll(() => {
  // A quiet dual-mono tone (identical L and R): -43 LUFS-ish, zero stereo width.
  quiet = makeFixture("quiet.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=44100",
    "-af", "volume=0.08", "-ac", "2",
  ]);
  // Two independent pink-noise sources, one per channel: uncorrelated, ~50% side energy.
  wide = makeFixture("wide.wav", [
    "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.05:duration=3:sample_rate=44100",
    "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.05:duration=3:sample_rate=44100",
    "-filter_complex", "[0:a][1:a]join=inputs=2:channel_layout=stereo",
  ]);
  mono = makeFixture("mono.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=44100",
    "-ac", "1",
  ]);
  vid = makeFixture("vid.mp4", [
    "-f", "lavfi", "-i", "color=c=navy:s=64x64:d=3:r=10",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=44100",
    "-af", "volume=0.08", "-map", "0:v", "-map", "1:a", "-shortest",
  ]);
  silentVid = makeFixture("silent.mp4", [
    "-f", "lavfi", "-i", "color=c=navy:s=64x64:d=1:r=10",
  ]);
});

describe("loudness", () => {
  test("--measure-only reports loudness, octave bands and width without writing a file", () => {
    const before = fs.readdirSync(work).length;
    const { stdout, lufs } = report(quiet);
    expect(lufs).toBeLessThan(-30); // the fixture is quiet
    expect(stdout).toContain("loudness range:");
    expect(stdout).toContain("true peak:");
    expect(stdout).toContain("octave bands (mean level):");
    // Ten octave bands, ordered, with the 440 Hz tone loudest in the 500 Hz band.
    const bandLines = stdout.split("\n").filter((line) => /Hz\s+-?[\d.]+ dB|-inf dB/.test(line));
    expect(bandLines.length).toBe(10);
    const level = (hz: number) => Number(new RegExp(`${hz} Hz\\s+(-?[\\d.]+|-inf) dB`).exec(stdout)?.[1]);
    expect(level(500)).toBeGreaterThan(level(1000)!);
    expect(level(1000)).toBeGreaterThan(level(8000)!);
    expect(stdout).toContain("stereo width:"); // dual mono: identical channels
    expect(stdout).toContain("correlation 1.00");
    expect(fs.readdirSync(work).length).toBe(before); // nothing written
  }, 60_000);

  test("--measure-only measures stereo width of an uncorrelated mix", () => {
    const { stdout } = report(wide);
    const width = Number(/stereo width:\s*(\d+)%/.exec(stdout)?.[1]);
    const correlation = Number(/correlation (-?[\d.]+)/.exec(stdout)?.[1]);
    expect(width).toBeGreaterThanOrEqual(35); // independent channels: ~50% side energy
    expect(width).toBeLessThanOrEqual(65);
    expect(correlation).toBeLessThan(0.3);
  }, 60_000);

  test("--measure-only calls a mono input mono", () => {
    expect(report(mono).stdout).toContain("mono input");
  }, 60_000);

  test("normalises to -14 LUFS by default and keeps the sample rate", async () => {
    const out = cli(quiet, "--loudness");
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    expect(path.basename(file)).toBe("quiet_loudness.wav");
    const info = await probe(file);
    expect(info.sampleRate).toBe(44100); // loudnorm's 192 kHz is undone
    expect(info.duration).toBeGreaterThanOrEqual(2.8);
    expect(report(file).lufs).toBeLessThanOrEqual(-13.4);
    expect(report(file).lufs).toBeGreaterThanOrEqual(-14.6);
  }, 60_000);

  test("-I and --tp set the targets", () => {
    const out = cli(quiet, "--loudness", "-I", "-16", "--tp", "-1.5", "-o", "norm16.wav");
    expect(out.exitCode).toBe(0);
    const { lufs } = report(path.join(work, "norm16.wav"));
    expect(lufs).toBeLessThanOrEqual(-15.4);
    expect(lufs).toBeGreaterThanOrEqual(-16.6);
  }, 60_000);

  test("--lra tightens the loudness-range target without failing", () => {
    expect(cli(quiet, "--loudness", "--lra", "7", "-o", "tight.wav").exitCode).toBe(0);
  }, 60_000);

  test("normalising video copies the video stream", async () => {
    const out = cli(vid, "--loudness");
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    expect(path.basename(file)).toBe("vid_loudness.mp4");
    const info = await probe(file);
    expect(info.hasVideo).toBe(true);
    expect(info.hasAudio).toBe(true);
    expect(info.duration).toBeGreaterThanOrEqual(2.8);
    expect(report(file).lufs).toBeLessThanOrEqual(-13.4);
  }, 60_000);

  test("bad arguments exit 2", () => {
    expect(cli(silentVid, "--loudness").exitCode).toBe(2); // no audio
    expect(cli(quiet, "--loudness", "--i", "abc").exitCode).toBe(2);
    expect(cli(quiet, "--loudness", "--i", "-3").exitCode).toBe(2); // above the -5 LUFS ceiling
    expect(cli(quiet, "--loudness", "--tp", "-20").exitCode).toBe(2);
    expect(cli(quiet, "--loudness", "--lra", "0").exitCode).toBe(2);
    expect(cli("missing.wav", "--loudness").exitCode).toBe(2);
  }, 60_000);
});
