/** The --cut script: single clips (--start/--end, --start/--duration), joined segments,
 *  fast stream copy vs --accurate re-encode, audio-only outputs and the argument errors. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as path from "node:path";
import { cli, makeFixture, work } from "./support";
import { probe } from "../src/shared";

let clip: string;
let wav: string;

/** Duration of a file in seconds (probe). */
async function duration(file: string): Promise<number | undefined> {
  return (await probe(file)).duration;
}

beforeAll(() => {
  // A 10 s clip with audio, every frame a keyframe (-g 1) so stream-copy cuts are exact.
  clip = makeFixture("clip.mp4", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=10:sample_rate=44100",
    "-f", "lavfi", "-i", "color=c=navy:s=320x240:d=10:r=10",
    "-filter_complex", "[1:v]format=yuv420p[v];[0:a]anull[a]",
    "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-g", "1", "-shortest",
  ]);
  wav = makeFixture("talk.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=10:sample_rate=44100",
  ]);
});

describe("cut", () => {
  test("--start/--end cuts a clip (fast stream copy)", async () => {
    const out = cli(clip, "--cut", "--start", "00:00:02", "--end", "00:00:05", "-o", "part.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "part.mp4"));
    expect(info.hasVideo).toBe(true);
    expect(info.hasAudio).toBe(true);
    expect(info.duration!).toBeCloseTo(3, 1);
  }, 60_000);

  test("--start with --duration cuts a clip", async () => {
    const out = cli(clip, "--cut", "--start", "3.5", "--duration", "2", "-o", "span.mp4");
    expect(out.exitCode).toBe(0);
    expect((await duration(path.join(work, "span.mp4")))!).toBeCloseTo(2, 1);
  }, 60_000);

  test("--accurate re-encodes for an exact cut", async () => {
    const out = cli(clip, "--cut", "--start", "1.25", "--duration", "2.5", "--accurate", "-o", "exact.mp4");
    expect(out.exitCode).toBe(0);
    expect((await duration(path.join(work, "exact.mp4")))!).toBeCloseTo(2.5, 1);
  }, 60_000);

  test("--segments joins several segments into one output", async () => {
    const out = cli(clip, "--cut", "--segments", "1-2,5-7", "-o", "joined.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "joined.mp4"));
    expect(info.hasVideo).toBe(true);
    expect(info.hasAudio).toBe(true);
    expect(info.duration!).toBeCloseTo(3, 1); // 1 s + 2 s
  }, 60_000);

  test("--segments with --accurate joins via one re-encode", async () => {
    const out = cli(clip, "--cut", "--segments", "0:01-0:03,0:06-0:08", "--accurate", "-o", "joined_exact.mp4");
    expect(out.exitCode).toBe(0);
    expect((await duration(path.join(work, "joined_exact.mp4")))!).toBeCloseTo(4, 1);
  }, 60_000);

  test("an audio-only output extracts the audio (video in, WAV out)", async () => {
    const out = cli(clip, "--cut", "--start", "2", "--end", "4", "-o", "part.wav");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "part.wav"));
    expect(info.hasVideo).toBe(false);
    expect(info.hasAudio).toBe(true);
    expect(info.duration!).toBeCloseTo(2, 1);
  }, 60_000);

  test("sample-exact cut of a WAV with --accurate", async () => {
    const out = cli(wav, "--cut", "--start", "1.2345", "--end", "2.3456", "--accurate", "-o", "part2.wav");
    expect(out.exitCode).toBe(0);
    expect((await duration(path.join(work, "part2.wav")))!).toBeCloseTo(2.3456 - 1.2345, 1);
  }, 60_000);

  test("default output is <stem>_cut<ext> next to the input", async () => {
    const out = cli(clip, "--cut", "--start", "1", "--duration", "1");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString().trim()).toBe(path.join(work, "clip_cut.mp4"));
  }, 60_000);

  test("bad arguments exit 2", () => {
    expect(cli(clip, "--cut").exitCode).toBe(2); // no start
    expect(cli(clip, "--cut", "--start", "2").exitCode).toBe(2); // no end/duration
    expect(cli(clip, "--cut", "--start", "2", "--end", "5", "--duration", "3").exitCode).toBe(2); // exclusive
    expect(cli(clip, "--cut", "--start", "5", "--end", "2").exitCode).toBe(2); // end before start
    expect(cli(clip, "--cut", "--start", "12", "--end", "20").exitCode).toBe(2); // past the input
    expect(cli(clip, "--cut", "--start", "noon", "--end", "5").exitCode).toBe(2); // bad time
    expect(cli(clip, "--cut", "--start", "2", "--duration", "-1").exitCode).toBe(2);
    expect(cli(clip, "--cut", "--segments", "2-5", "--start", "1").exitCode).toBe(2); // exclusive
    expect(cli(clip, "--cut", "--segments", "5-2").exitCode).toBe(2); // end before start
    expect(cli(clip, "--cut", "--segments", "2").exitCode).toBe(2); // no dash
    expect(cli(clip, "--cut", "--segments", "").exitCode).toBe(2);
    expect(cli("missing.mp4", "--cut", "--start", "1", "--end", "2").exitCode).toBe(2);
  }, 60_000);
});