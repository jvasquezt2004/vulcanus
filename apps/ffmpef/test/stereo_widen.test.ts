/** --stereo-widen: the side component grows with the widen factor; mono is refused. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as path from "node:path";
import { cli, makeFixture, measure, resolved, work } from "./support";

let stereo: string;
let mono: string;

beforeAll(() => {
  // A real stereo source: a sine panned asymmetrically (L full, R half) so the side is non-zero.
  stereo = makeFixture("band.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=44100",
    "-af", "volume=0.4,pan=stereo|c0=c0|c1=0.5*c0",
    "-ac", "2",
  ]);
  mono = makeFixture("mono.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=44100",
    "-af", "volume=0.4",
    "-ac", "1",
  ]);
});

describe("stereo-widen", () => {
  test("widens the stereo image (-o short flag)", () => {
    const out = cli(stereo, "--stereo-widen", "1", "-o", "wide.wav");
    expect(out.exitCode).toBe(0);
    expect(resolved(out.stdout.toString().trim())).toBe(path.join(work, "wide.wav"));
    // k = 1 + 1 = 2: the side component doubles.
    expect(measure(path.join(work, "wide.wav"), "side")).toBeGreaterThan(measure(stereo, "side") * 1.5);
  });

  test("default widen 0.5 grows the side but less than 1", () => {
    const out = cli(stereo, "--stereo-widen", "0.5", "-o", "half.wav");
    expect(out.exitCode).toBe(0);
    const side = measure(path.join(work, "half.wav"), "side");
    const base = measure(stereo, "side");
    expect(side).toBeGreaterThan(base * 1.2);
    expect(side).toBeLessThan(base * 1.8);
  });

  test("mono sources are refused", () => {
    const out = cli(mono, "--stereo-widen");
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain("stereo");
  });

  test("out-of-range widen exits 2", () => {
    const out = cli(stereo, "--stereo-widen", "5");
    expect(out.exitCode).toBe(2);
  });
});