/** The --deinterlace and --check-interlace scripts: bob and field modes, --only-interlaced
 *  pass-through, the idet verdicts and the argument errors around them. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as path from "node:path";
import { cli, makeFixture, work } from "./support";
import { probe } from "../src/shared";

let interlaced: string;
let progressive: string;

beforeAll(() => {
  // Truly interlaced (TFF) footage: testsrc2 has the motion/detail idet needs to classify it.
  interlaced = makeFixture("interlaced.mp4", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100",
    "-f", "lavfi", "-i", "testsrc2=s=320x240:r=25:d=2",
    "-filter_complex", "[1:v]interlace=lowpass=off,format=yuv420p[v]",
    "-map", "[v]", "-map", "0:a", "-shortest",
  ]);
  // Clean progressive footage (slow gradient: idet reports it as progressive).
  progressive = makeFixture("progressive.mp4", [
    "-f", "lavfi", "-i", "gradients=s=320x240:r=25:d=2:speed=0.02",
  ]);
});

describe("check-interlace", () => {
  test("reports interlaced (tff) for interlaced footage", () => {
    const out = cli(interlaced, "--check-interlace");
    expect(out.exitCode).toBe(0);
    const line = out.stdout.toString();
    expect(line).toContain("interlaced (tff)");
    expect(line).toContain("multi-frame:");
  }, 60_000);

  test("reports progressive for progressive footage", () => {
    const out = cli(progressive, "--check-interlace");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString()).toContain("progressive");
  }, 60_000);

  test("bad input exits 2", () => {
    expect(cli(progressive, "--check-interlace", "--bogus", "1").exitCode).toBe(0); // extra flags ignored
    expect(cli("missing.mp4", "--check-interlace").exitCode).toBe(2);
  }, 60_000);
});

describe("deinterlace", () => {
  test("default bob mode deinterlaces with yadif and keeps the audio", async () => {
    const out = cli(interlaced, "--deinterlace", "-o", "bob.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "bob.mp4"));
    expect(info.hasVideo).toBe(true);
    expect(info.width).toBe(320);
    expect(info.height).toBe(240); // bob keeps the frame size
    expect(info.fps).toBe(2 * (await probe(interlaced)).fps!); // one frame per field: 25i becomes 50p
    expect(info.hasAudio).toBe(true);
  }, 60_000);

  test("--mode field --parity tff keeps the top field (half height)", async () => {
    const out = cli(interlaced, "--deinterlace", "--mode", "field", "--parity", "tff", "-o", "field.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "field.mp4"));
    expect(info.width).toBe(320);
    expect(info.height).toBe(120);
  }, 60_000);

  test("--mode field --parity bff keeps the bottom field", async () => {
    const out = cli(interlaced, "--deinterlace", "--mode", "field", "--parity", "bff", "-o", "fieldbff.mp4");
    expect(out.exitCode).toBe(0);
    expect((await probe(path.join(work, "fieldbff.mp4"))).height).toBe(120);
  }, 60_000);

  test("--parity is assumed for bob mode", async () => {
    const out = cli(interlaced, "--deinterlace", "--parity", "bff", "-o", "assumed.mp4");
    expect(out.exitCode).toBe(0);
    expect((await probe(path.join(work, "assumed.mp4"))).hasVideo).toBe(true);
  }, 60_000);

  test("--only-interlaced stream-copies progressive footage", async () => {
    const out = cli(progressive, "--deinterlace", "--only-interlaced", "-o", "passthru.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "passthru.mp4"));
    expect(info.width).toBe(320);
    expect(info.height).toBe(240);
  }, 60_000);

  test("--only-interlaced still deinterlaces interlaced footage", async () => {
    const out = cli(interlaced, "--deinterlace", "--only-interlaced", "-o", "detected.mp4");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "detected.mp4"));
    expect(info.hasVideo).toBe(true);
    expect(info.height).toBe(240);
  }, 60_000);

  test("default output is <stem>_deinterlace<ext> next to the input", async () => {
    const out = cli(interlaced, "--deinterlace");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString().trim()).toBe(path.join(work, "interlaced_deinterlace.mp4"));
  }, 60_000);

  test("bad arguments exit 2", () => {
    expect(cli(interlaced, "--deinterlace", "--mode", "field").exitCode).toBe(2); // field needs parity
    expect(cli(interlaced, "--deinterlace", "--mode", "field", "--parity", "ttf").exitCode).toBe(2);
    expect(cli(interlaced, "--deinterlace", "--parity", "middle").exitCode).toBe(2);
    expect(cli(interlaced, "--deinterlace", "--mode", "weave").exitCode).toBe(2);
    expect(cli(progressive, "--check-interlace").exitCode).toBe(0); // sanity
    expect(cli("missing.mp4", "--deinterlace").exitCode).toBe(2);
    expect(cli(progressive, "--deinterlace").exitCode).toBe(0); // deinterlacing progressive is allowed
  }, 120_000);
});