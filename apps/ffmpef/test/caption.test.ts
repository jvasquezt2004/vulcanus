/** The --caption script (burn, soft embed, --write-srt, karaoke) and the --convert script
 *  (word-cue JSON to ASS), including the pattern-mismatch error with its example. */
import { describe, expect, test, beforeAll } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { cli, makeFixture, resolved, work } from "./support";
import { buildAss, fontForLanguage, groupWords, parseSrt, parseWordCues, STYLE_PRESETS, STYLES, type AssStyle } from "../caption/captions";
import { catalogFonts, resolveFont } from "../caption/fonts";

const ffmpeg = ffmpegPath!;

let video: string;
let srt: string;
let cues: string;

/** Count pixels matching a predicate in one frame (e.g. burned text on the navy fixture). */
function matchingPixels(file: string, at: number, test: (r: number, g: number, b: number) => boolean): number {
  const out = Bun.spawnSync([ffmpeg, "-y", "-ss", String(at), "-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  if (out.exitCode !== 0) throw new Error(`decode failed: ${out.stderr.toString().slice(-200)}`);
  const buf = out.stdout;
  let count = 0;
  for (let i = 0; i < buf.length; i += 3) {
    if (test(buf[i]!, buf[i + 1]!, buf[i + 2]!)) count++;
  }
  return count;
}

/** Count near-white pixels in one frame. */
function brightPixels(file: string, at: number): number {
  return matchingPixels(file, at, (r, g, b) => r > 150 && g > 150 && b > 150);
}

beforeAll(() => {
  video = makeFixture("video.mp4", [
    "-f", "lavfi", "-i", "color=c=navy:s=320x240:d=6:r=10",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=6:sample_rate=44100",
    "-map", "0:v", "-map", "1:a", "-shortest",
  ]);
  srt = path.join(work, "subs.srt");
  fs.writeFileSync(
    srt,
    "1\n00:00:01,000 --> 00:00:03,000\nHola mundo\n\n2\n00:00:03,500 --> 00:00:05,000\nSegunda linea\n",
  );
  cues = path.join(work, "cues.json");
  fs.writeFileSync(
    cues,
    JSON.stringify([
      { text: "¿Le", start: 0.2, end: 0.5, refined: true },
      { text: "abrirías", start: 0.6, end: 1.2, refined: true },
      { text: "la", start: 1.3, end: 1.5, refined: true },
      { text: "puerta", start: 1.6, end: 2.1, refined: true },
    ]),
  );
});

describe("caption", () => {
  test("burns an SRT into the video", async () => {
    const out = cli(video, "--caption", "--srt", srt);
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    expect(brightPixels(file, 2)).toBeGreaterThan(0); // the text is on screen at t=2
    expect(brightPixels(file, 5.5)).toBe(0); // and gone after the last cue
  }, 60_000);

  test("burns word-cue karaoke with pop animation", async () => {
    const out = cli(video, "--caption", "--text", cues, "--karaoke", "--karaoke-style", "word", "--animate", "pop");
    expect(out.exitCode).toBe(0);
    const file = resolved(out.stdout.toString().trim());
    expect(brightPixels(file, 1)).toBeGreaterThan(0);
  }, 60_000);

  test("--write-srt produces only the sidecar", async () => {
    const out = cli("--caption", "--text", cues, "--write-srt", "sidecar.srt");
    expect(out.exitCode).toBe(0);
    expect(out.stdout.toString().trim()).toBe("sidecar.srt");
    const text = fs.readFileSync(path.join(work, "sidecar.srt"), "utf8");
    expect(text).toContain("00:00:00,200 --> 00:00:02,100");
    expect(text).toContain("¿Le abrirías la puerta");
  }, 30_000);

  test("--soft embeds a toggleable track (mov_text in mp4, ASS in mkv)", async () => {
    const mp4 = cli(video, "--caption", "--srt", srt, "--soft", "-o", "soft.mp4");
    expect(mp4.exitCode).toBe(0);
    const probeMp4 = Bun.spawnSync([ffmpeg, "-i", path.join(work, "soft.mp4")]);
    expect(probeMp4.stderr.toString()).toContain("Subtitle: mov_text");
    const mkv = cli(video, "--caption", "--text", cues, "--soft", "-o", "soft.mkv");
    expect(mkv.exitCode).toBe(0);
    const probeMkv = Bun.spawnSync([ffmpeg, "-i", path.join(work, "soft.mkv")]);
    expect(probeMkv.stderr.toString()).toContain("Subtitle: ass");
  }, 60_000);

  test("--offset, --max-lines and --min-duration are accepted", async () => {
    const out = cli(video, "--caption", "--srt", srt, "--offset", "-0.4", "--max-lines", "2", "--min-duration", "1.2", "-o", "tuned.mp4");
    expect(out.exitCode).toBe(0);
    expect(brightPixels(path.join(work, "tuned.mp4"), 1.6)).toBeGreaterThan(0);
  }, 60_000);

  test("bad arguments exit 2", () => {
    expect(cli(video, "--caption").exitCode).toBe(2); // no --srt/--text
    expect(cli(video, "--caption", "--srt", srt, "--text", cues).exitCode).toBe(2); // both
    expect(cli(video, "--caption", "--srt", srt, "--karaoke").exitCode).toBe(2); // karaoke needs words
    expect(cli("--caption", "--write-srt", "x.srt").exitCode).toBe(2); // no --text
    expect(cli(video, "--caption", "--write-srt", "x.srt").exitCode).toBe(2); // sidecar mode takes no video
    expect(cli(video, "--caption", "--srt", srt, "--lang", "xx").exitCode).toBe(2); // unknown language
  }, 60_000);
});

describe("fontForLanguage", () => {
  test("Latin-script languages keep the style font; other scripts get a covering font", () => {
    for (const lang of ["es", "fr", "en", "de", "pt-BR", "it_IT", "PL"]) expect(fontForLanguage(lang)).toBeUndefined();
    expect(fontForLanguage("ko")).toBe("NanumGothic");
    expect(fontForLanguage("zh")).toBe("Noto Sans CJK SC");
    expect(fontForLanguage("zh-TW")).toBe("Noto Sans CJK TC");
    expect(fontForLanguage("uk")).toBe("DejaVu Sans");
    expect(fontForLanguage("he")).toBe("Noto Sans Hebrew");
    expect(() => fontForLanguage("xx")).toThrow();
  });

  test("--lang es burns with the style font", () => {
    const out = cli(video, "--caption", "--srt", srt, "--lang", "es", "--out", "lang_es.mp4");
    expect(out.exitCode).toBe(0);
    expect(brightPixels(path.join(work, "lang_es.mp4"), 1.6)).toBeGreaterThan(0);
  }, 60_000);
});

describe("convert", () => {
  test("writes an ASS file and defaults to the input stem", async () => {
    const out = cli(cues, "--convert", "words.ass");
    expect(out.exitCode).toBe(0);
    const ass = fs.readFileSync(path.join(work, "words.ass"), "utf8");
    expect(ass).toContain("[Script Info]");
    expect(ass).toContain("Dialogue: 0,0:00:00.20,0:00:02.10,Default,,0,0,0,,¿Le abrirías la puerta");
    const bare = cli(cues, "--convert");
    expect(bare.exitCode).toBe(0);
    expect(bare.stdout.toString().trim()).toBe(path.join(work, "cues.ass"));
    expect(fs.existsSync(path.join(work, "cues.ass"))).toBe(true);
  }, 30_000);

  test("a file that does not match the pattern fails with an example", () => {
    const bad = path.join(work, "bad.json");
    fs.writeFileSync(bad, '[{"text": 5, "start": 0, "end": 1}]');
    const out = cli(bad, "--convert", "bad.ass");
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain("Expected a JSON array like:");
    expect(out.stderr.toString()).toContain('"text": "¿Le"');
  }, 30_000);
});

describe("caption styles and fonts", () => {
  const baseStyle = (over: Partial<AssStyle>): AssStyle => ({
    width: 1920,
    height: 1080,
    font: "Arial",
    size: 28,
    alignment: 2,
    karaoke: false,
    karaokeStyle: "line",
    pop: false,
    ...STYLE_PRESETS.minimal!,
    ...over,
  });

  test("there are at least five base styles", () => {
    expect(STYLES.length).toBeGreaterThanOrEqual(5);
    for (const name of STYLES) expect(STYLE_PRESETS[name]).toBeDefined();
  });

  test("every style burns", async () => {
    // An unknown font name is passed through to libass (no download), so this stays offline.
    for (const style of STYLES) {
      const out = cli(video, "--caption", "--srt", srt, "--style", style, "--font", "Caption Test Sans", "-o", `style-${style}.mp4`);
      expect(out.exitCode).toBe(0);
    }
    // White text for the light styles, green for retro.
    expect(brightPixels(`${work}/style-minimal.mp4`, 2)).toBeGreaterThan(0);
    expect(brightPixels(`${work}/style-boxed.mp4`, 2)).toBeGreaterThan(0);
    const green = matchingPixels(`${work}/style-retro.mp4`, 2, (r, g, b) => g > 150 && r < 100 && b < 100);
    expect(green).toBeGreaterThan(0);
  }, 120_000);

  test("an unknown --style exits 2", () => {
    expect(cli(video, "--caption", "--srt", srt, "--style", "sparkly").exitCode).toBe(2);
  }, 30_000);

  test("resolveFont passes unknown names through without downloading", async () => {
    const resolvedFont = await resolveFont("Definitely Not A Real Font xyz");
    expect(resolvedFont.name).toBe("Definitely Not A Real Font xyz");
    expect(resolvedFont.fontsdir).toBeUndefined();
  }, 30_000);

  test("the catalog holds the caption fonts", () => {
    const families = catalogFonts();
    for (const font of ["Anton", "Bebas Neue", "Poppins", "Press Start 2P"]) {
      expect(families).toContain(font);
    }
  });

  test("buildAss applies the style preset (bold style is uppercase)", () => {
    const grouped = groupWords(parseWordCues(cues));
    const ass = buildAss(grouped, baseStyle({ ...STYLE_PRESETS.bold!, font: "Anton" }));
    expect(ass).toContain("¿LE ABRIRÍAS LA PUERTA");
    const retro = buildAss(grouped, baseStyle({ ...STYLE_PRESETS.retro!, font: "Press Start 2P" }));
    expect(retro).toContain("&H0000FF00&"); // green text
  });
});

describe("caption helpers", () => {
  test("parseWordCues sorts by start and groups on gaps", () => {
    const file = path.join(work, "group.json");
    fs.writeFileSync(
      file,
      JSON.stringify([
        { text: "one", start: 1.0, end: 1.4 },
        { text: "two", start: 3.0, end: 3.4 }, // gap > 0.5 s: a new cue
      ]),
    );
    const words = parseWordCues(file);
    expect(words.map((word) => word.text)).toEqual(["one", "two"]);
    const grouped = groupWords(words);
    expect(grouped.length).toBe(2);
  });

  test("parseSrt reads timings and words", () => {
    const parsed = parseSrt(srt);
    expect(parsed.length).toBe(2);
    expect(parsed[0]!.start).toBe(1);
    expect(parsed[0]!.text).toBe("Hola mundo");
    expect(parsed[0]!.words.map((word) => word.text)).toEqual(["Hola", "mundo"]);
  });

  test("buildAss emits karaoke tags per style", () => {
    const base = { width: 1920, height: 1080, font: "Arial", size: 28, alignment: 2 as const, ...STYLE_PRESETS.minimal! };
    const grouped = groupWords(parseWordCues(cues));
    const line = buildAss(grouped, { ...base, karaoke: true, karaokeStyle: "line", pop: false });
    expect(line).toContain("{\\k");
    const word = buildAss(grouped, { ...base, karaoke: true, karaokeStyle: "word", pop: true });
    expect(word).toContain("\\b1"); // the active word is emboldened
    expect((word.match(/Dialogue:/g) ?? []).length).toBe(grouped[0]!.words.length); // one event per word
  });
});