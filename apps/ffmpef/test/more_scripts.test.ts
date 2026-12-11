/** The second batch of audio scripts: downmix, replace, extract, audio-stream selection,
 *  eq / eq-file, tempo, channel and multi-stem track export. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { cli, makeFixture, measure, peaks, resolved, work } from "./support";
import { channelCount, probe, runFfmpeg } from "../src/shared";

let center51: string;
let hot51: string;
let side51: string;
let stereoLR: string;
let vidclip: string;
let narration: string;
let multi: string;
let tone1k: string;
let rumble30: string;
let line48: string;
let picmov: string;
let musicStem: string;
let fxStem: string;
let curveOk: string;
let curveHot: string;

beforeAll(() => {
  // 5.1 with only the center channel active (a clean ITU downmix target).
  center51 = makeFixture("center51.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=44100",
    "-af", "volume=0.8,pan=5.1|c0=0*c0|c1=0*c0|c2=c0|c3=0*c0|c4=0*c0|c5=0*c0",
  ]);
  // A hot 5.1 mix: the same tone in every main channel, so the ITU sum lands far over full scale.
  hot51 = makeFixture("hot51.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=48000",
    "-af", "volume=0.9,pan=5.1|c0=c0|c1=c0|c2=c0|c3=0*c0|c4=c0|c5=c0",
    "-c:a", "pcm_f32le",
  ]);
  // 5.1(side) AAC in MP4: written with a PCE, it reads back as an unlabelled "6 channels"
  // that the AAC encoder refuses (the HDR-to-SDR chain broke on this).
  side51 = makeFixture("side51.mp4", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=48000",
    "-f", "lavfi", "-i", "color=c=gray:s=64x64:d=2:r=10",
    "-filter_complex", "[0:a]volume=0.3,pan=5.1(side)|c0=c0|c1=c0|c2=c0|c3=0*c0|c4=c0|c5=c0[a]",
    "-map", "1:v", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
  ]);
  // Stereo with a louder left and quieter right channel.
  stereoLR = makeFixture("stereoLR.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=44100",
    "-af", "volume=0.4,pan=stereo|c0=c0|c1=0.5*c0",
    "-ac", "2",
  ]);
  vidclip = makeFixture("vidclip.mp4", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100",
    "-f", "lavfi", "-i", "color=c=navy:s=64x64:d=2:r=10",
    "-filter_complex", "[1:v]format=yuv420p[v];[0:a]anull[a]",
    "-map", "[v]", "-map", "[a]", "-shortest",
  ]);
  narration = makeFixture("narration.wav", [
    "-f", "lavfi", "-i", "sine=frequency=330:duration=1:sample_rate=44100",
    "-af", "volume=0.5",
  ]);
  // Two audio tracks with clearly different levels: quiet (0.2) first, loud (0.9) second.
  multi = makeFixture("multi.mkv", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=44100",
    "-f", "lavfi", "-i", "sine=frequency=550:duration=1:sample_rate=44100",
    "-filter_complex", "[0:a]volume=0.2[a];[1:a]volume=0.9[b]",
    "-map", "[a]", "-map", "[b]", "-c:a", "aac",
  ]);
  tone1k = makeFixture("tone1k.wav", [
    "-f", "lavfi", "-i", "sine=frequency=1000:duration=1:sample_rate=44100",
    "-af", "volume=0.25",
  ]);
  rumble30 = makeFixture("rumble30.wav", [
    "-f", "lavfi", "-i", "sine=frequency=30:duration=1:sample_rate=44100",
    "-af", "volume=0.5",
  ]);
  line48 = makeFixture("line48.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=48000",
  ]);
  picmov = makeFixture("pic.mov", [
    "-f", "lavfi", "-i", "color=c=gray:s=64x64:d=2:r=10",
    "-pix_fmt", "yuv420p",
  ]);
  musicStem = makeFixture("music.wav", [
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=44100",
    "-af", "volume=0.5",
  ]);
  fxStem = makeFixture("fx.wav", [
    "-f", "lavfi", "-i", "sine=frequency=550:duration=1:sample_rate=44100",
    "-af", "volume=0.3",
  ]);
  curveOk = path.join(work, "curve_ok.json");
  fs.writeFileSync(curveOk, JSON.stringify([{ freq: 1000, gain: 4 }]));
  curveHot = path.join(work, "curve_hot.json");
  fs.writeFileSync(curveHot, JSON.stringify([{ freq: 100, gain: 8 }]));
});

describe("downmix", () => {
  test("5.1 with an active center lands equally in L and R", async () => {
    const out = cli(center51, "--downmix");
    expect(out.exitCode).toBe(0);
    const result = resolved(out.stdout.toString().trim());
    const info = await probe(result);
    expect(channelCount(info.layout)).toBe(2);
    // Center-only input: the side component (L-R) is ~zero, the mix is audible.
    expect(measure(result, "side")).toBeLessThan(2);
    expect(measure(result, "mono")).toBeGreaterThan(100);
  });

  test("a hot mix is scaled under the true-peak ceiling", () => {
    const out = cli(hot51, "--downmix", "-o", "hot_downmix.wav");
    expect(out.exitCode).toBe(0);
    const { sample, truePeak } = peaks(path.join(work, "hot_downmix.wav"));
    expect(sample).toBeLessThan(-1);
    expect(truePeak).toBeLessThan(-1);
  });

  test("stereo sources are refused", () => {
    const out = cli(stereoLR, "--downmix");
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain("5.1");
  });
});

describe("non-standard channel layouts", () => {
  test("a fixture that reads back as unlabelled 6 channels breaks a plain re-encode, leaving no file", async () => {
    expect((await probe(side51)).layout).toBe("6 channels");
    const target = path.join(work, "plain_reencode.mp4");
    await expect(runFfmpeg(["-i", side51, "-c:v", "copy", "-c:a", "aac", target])).rejects.toThrow();
    expect(fs.existsSync(target)).toBe(false); // the failed run's empty output is removed
  });

  test("scripts relabel it as 5.1 and keep the user's file name", async () => {
    const fit = cli(side51, "--fit", "blur", "--aspect", "9:16");
    expect(fit.exitCode).toBe(0);
    const result = resolved(fit.stdout.toString().trim());
    expect(result).toBe(path.join(work, "side51_fit.mp4"));
    expect((await probe(result)).layout).toBe("5.1");
    // ...and the next step of the chain re-encodes it again.
    const exported = cli(result, "--export", "--preset", "youtube", "-o", "side51_youtube.mp4");
    expect(exported.exitCode).toBe(0);
    expect((await probe(path.join(work, "side51_youtube.mp4"))).layout).toBe("5.1");
  }, 120_000);
});

describe("replace", () => {
  test("swaps the audio track and keeps the video", async () => {
    const out = cli(vidclip, "--replace", narration);
    expect(out.exitCode).toBe(0);
    const result = resolved(out.stdout.toString().trim());
    expect(result).toBe(path.join(work, "vidclip_replace.mp4"));
    const info = await probe(result);
    expect(info.hasVideo).toBe(true);
    expect(info.hasAudio).toBe(true);
  });

  test("a missing replacement exits 2", () => {
    const out = cli(vidclip, "--replace", "nope.wav");
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain("not found");
  });
});

describe("extract", () => {
  test("writes audio-only output", async () => {
    const out = cli(vidclip, "--extract", "-o", "aud.wav");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "aud.wav"));
    expect(info.hasAudio).toBe(true);
    expect(info.hasVideo).toBe(false);
  });

  test("respects --audio-stream", () => {
    const first = cli(multi, "--audio-stream", "0", "--extract", "-o", "t0.wav");
    const second = cli(multi, "--audio-stream", "1", "--extract", "-o", "t1.wav");
    expect(first.exitCode).toBe(0);
    expect(second.exitCode).toBe(0);
    // Track 0 was built at 0.2, track 1 at 0.9.
    expect(measure(path.join(work, "t1.wav"))).toBeGreaterThan(measure(path.join(work, "t0.wav")) * 2);
  });
});

describe("eq", () => {
  test("highpass removes rumble", () => {
    // highpass is first-order (-6 dB/oct): two 40 Hz stages leave well under a third of a 30 Hz rumble.
    const out = cli(rumble30, "--eq", "highpass:40", "--eq", "highpass:40", "-o", "hp.wav");
    expect(out.exitCode).toBe(0);
    expect(measure(path.join(work, "hp.wav"))).toBeLessThan(measure(rumble30) * 0.35);
  });

  test("a peak band boosts its frequency", () => {
    const out = cli(tone1k, "--eq", "peak:1000:+3:q=1.0", "-o", "boost.wav");
    expect(out.exitCode).toBe(0);
    expect(measure(path.join(work, "boost.wav"))).toBeGreaterThan(measure(tone1k) * 1.2);
  });

  test("the typed chain from the docs runs", () => {
    const out = cli(tone1k, "--eq", "peak:1000:+3:q=1.0", "--eq", "lowshelf:120:-2", "--eq", "highpass:40", "-o", "chain.wav");
    expect(out.exitCode).toBe(0);
  });

  test("--eq-file applies curve bands within --eq-max-gain", () => {
    const out = cli(tone1k, "--eq-file", curveOk, "--eq-max-gain", "6", "-o", "curve.wav");
    expect(out.exitCode).toBe(0);
    expect(measure(path.join(work, "curve.wav"))).toBeGreaterThan(measure(tone1k) * 1.2);
  });

  test("a band over --eq-max-gain is refused", () => {
    const out = cli(tone1k, "--eq-file", curveHot, "--eq-max-gain", "6", "-o", "x.wav");
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain("more than");
  });

  test("--eq with --eq-file exits 2, unknown types exit 2", () => {
    expect(cli(tone1k, "--eq", "highpass:40", "--eq-file", curveOk, "-o", "x.wav").exitCode).toBe(2);
    const unknown = cli(tone1k, "--eq", "notch:1000:+3", "-o", "x.wav");
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr.toString()).toContain("unknown type");
  });
});

describe("tempo", () => {
  test("1.25x with --length-samples 96000 is exactly 2 s at 48 kHz", async () => {
    const out = cli(line48, "--tempo", "1.25", "--length-samples", "96000", "-o", "fit.wav");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "fit.wav"));
    expect(info.duration!).toBeGreaterThan(1.98);
    expect(info.duration!).toBeLessThan(2.02);
    expect(info.sampleRate).toBe(48000);
  });

  test("tempo beyond the atempo range chains stages", async () => {
    const out = cli(line48, "--tempo", "3", "-o", "fast.wav");
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "fast.wav"));
    expect(info.duration!).toBeGreaterThan(0.6);
    expect(info.duration!).toBeLessThan(0.75);
  });

  test("a non-positive tempo exits 2", () => {
    expect(cli(line48, "--tempo", "0", "-o", "x.wav").exitCode).toBe(2);
  });
});

describe("channel", () => {
  test("isolates the requested channel and resamples", async () => {
    const quiet = cli(stereoLR, "--channel", "1", "--sample-rate", "48000", "-o", "mic2.wav");
    const loud = cli(stereoLR, "--channel", "0", "-o", "mic1.wav");
    expect(quiet.exitCode).toBe(0);
    expect(loud.exitCode).toBe(0);
    const info = await probe(path.join(work, "mic2.wav"));
    expect(channelCount(info.layout)).toBe(1);
    expect(info.sampleRate).toBe(48000);
    // Channel 0 was built louder than channel 1.
    expect(measure(path.join(work, "mic1.wav"))).toBeGreaterThan(measure(path.join(work, "mic2.wav")));
  });

  test("a channel that does not exist exits 2", () => {
    const out = cli(stereoLR, "--channel", "5", "-o", "x.wav");
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain("does not exist");
  });
});

describe("track", () => {
  test("writes one named, tagged stream per stem over the input video", async () => {
    const out = cli(
      picmov,
      "--track", musicStem, "--track", fxStem,
      "--track-name", "Dialogue", "--track-name", "Music",
      "--track-lang", "eng", "--track-lang", "eng",
      "-o", "stems.mov",
    );
    expect(out.exitCode).toBe(0);
    const info = await probe(path.join(work, "stems.mov"));
    expect(info.hasVideo).toBe(true);
    expect(info.audioStreams).toBe(2);
  });

  test("a missing stem or no stems exits 2", () => {
    expect(cli(picmov, "--track", "nope.wav", "-o", "x.mov").exitCode).toBe(2);
    expect(cli(picmov, "--track", "-o", "x.mov").exitCode).toBe(2);
  });
});