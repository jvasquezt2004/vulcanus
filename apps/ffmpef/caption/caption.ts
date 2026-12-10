/** --caption: burn subtitles into a video or embed them as a toggleable track.
 *
 *   ffmpef input.mp4 --caption --srt subs.srt
 *   ffmpef input.mp4 --caption --text cues.txt --animate pop --karaoke
 *   ffmpef input.mp4 --caption --text cues.txt --karaoke --karaoke-style word
 *   ffmpef input.mp4 --caption --srt subs.srt --font "Noto Sans CJK JP" --size 28 --position top
 *   ffmpef --caption --text cues.txt --write-srt cues.srt        only produce the SRT
 *   ffmpef input.mp4 --caption --text cues_ko.txt --lang ko      a covering font is picked
 *   ffmpef input.mp4 --caption --srt subs.srt --offset -0.4 --max-lines 2 --min-duration 1.2
 *
 * --srt takes an existing SRT; --text takes JSON word cues ([{text,start,end,refined}]) and can
 * drive word-by-word karaoke (--karaoke, --karaoke-style line|word) and pop-in (--animate pop).
 * --style minimal|bold|boxed|shadow|retro picks the base look (bold uses Anton, retro the pixel
 * font Press Start 2P; catalog fonts download on demand when not installed).
 * --soft embeds a toggleable track instead of burning (mkv keeps the styled ASS, mp4/mov get SRT).
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CliError, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";
import {
  applyCueOptions,
  buildAss,
  buildSrt,
  fontForLanguage,
  groupWords,
  parseSrt,
  parseWordCues,
  STYLE_PRESETS,
  STYLES,
  type AssStyle,
} from "./captions";
import { catalogFonts, resolveFont } from "./fonts";

/** Escape a path for use inside an ffmpeg filter argument. */
function filterPath(file: string): string {
  return file.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

const ALIGNMENT = { bottom: 2, middle: 5, top: 8 } as const;

export const caption: Script = {
  name: "caption",
  input: "optional",
  description: "Burn or embed SRT subtitles, or build word-by-word karaoke captions from JSON word cues.",
  usage:
    "--srt FILE or --text FILE (JSON word cues); --style minimal|bold|boxed|shadow|retro (default minimal); " +
    "--soft embeds a toggleable track instead of burning; " +
    "--write-srt [FILE.srt] writes just the SRT (no input video); --karaoke [--karaoke-style line|word] " +
    "[--animate none|pop]; --font NAME (installed fonts are used, catalog fonts " +
    `${catalogFonts().join(", ")} download on demand, others are substituted); ` +
    "--size <pt> (default 28); --position bottom|middle|top; --lang <code> picks a covering font; " +
    "--offset <s>; --max-lines <n>; --min-duration <s>",
  async run(input: string, options: Options): Promise<string> {
    const srtFile = options.optional("srt");
    const textField = options.optional("text");
    const video = input !== "" ? input : options.positional(0);

    // Sidecar mode: only produce the SRT from the word cues.
    if (options.has("write-srt")) {
      if (!textField) throw new CliError("--write-srt needs --text FILE (JSON word cues)");
      if (video !== undefined) throw new CliError("--write-srt produces a sidecar file; pass no input video");
      const cues = applyCueOptions(groupWords(parseWordCues(textField)), options);
      const value = options.last("write-srt");
      const parsed = path.parse(textField);
      const output = typeof value === "string" ? value : path.join(parsed.dir, `${parsed.name}.srt`);
      fs.writeFileSync(output, buildSrt(cues));
      return output;
    }

    if (video === undefined) {
      throw new CliError("caption needs an input video, or --write-srt to generate a sidecar file");
    }
    if (srtFile === undefined && textField === undefined) throw new CliError("pass --srt FILE or --text FILE");
    if (srtFile !== undefined && textField !== undefined) throw new CliError("--srt and --text are mutually exclusive");
    if (!fs.existsSync(video)) throw new CliError(`input file not found: ${video}`);

    const karaoke = options.has("karaoke");
    const karaokeStyle = options.pick("karaoke-style", ["line", "word"] as const, "line");
    if (karaokeStyle !== "line" && !karaoke) throw new CliError("--karaoke-style needs --karaoke");
    if (karaoke && srtFile !== undefined) throw new CliError("--karaoke needs --text (JSON word timings)");
    const animate = options.pick("animate", ["none", "pop"] as const, "none");
    const position = options.pick("position", ["bottom", "middle", "top"] as const, "bottom");
    const styleName = options.pick("style", STYLES, "minimal");
    const preset = STYLE_PRESETS[styleName]!;
    const size = options.range("size", options.number("size", 28), 4, 300);

    const info = await probe(video);
    if (!info.hasVideo) throw new CliError(`input has no video: ${video}`);
    const cues = applyCueOptions(srtFile !== undefined ? parseSrt(srtFile) : groupWords(parseWordCues(textField!)), options);
    if (cues.length === 0) throw new CliError(`no subtitle cues found in ${srtFile ?? textField}`);

    const requested = options.optional("font") ?? fontForLanguage(options.optional("lang")) ?? preset.font ?? "Arial";
    const font = await resolveFont(requested);
    const style: AssStyle = {
      width: info.width ?? 1920,
      height: info.height ?? 1080,
      font: font.name,
      size,
      alignment: ALIGNMENT[position],
      karaoke,
      karaokeStyle,
      pop: animate === "pop",
      bold: preset.bold,
      outline: preset.outline,
      shadow: preset.shadow,
      spacing: preset.spacing,
      borderStyle: preset.borderStyle,
      primary: preset.primary,
      outlineColour: preset.outlineColour,
      uppercase: preset.uppercase,
    };
    const output = outputPath(video, "caption", options);
    const ext = path.extname(output).toLowerCase();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ffmpef-caption-"));
    try {
      if (options.has("soft")) {
        // Embed a toggleable track; the video and audio streams are copied.
        let file: string;
        let codec: string;
        if (ext === ".mkv") {
          file = path.join(dir, "captions.ass"); // mkv keeps the styled ASS (karaoke included)
          codec = "ass";
        } else if (ext === ".mp4" || ext === ".mov" || ext === ".m4v") {
          file = path.join(dir, "captions.srt"); // mp4-family carries SRT as mov_text
          codec = "mov_text";
          fs.writeFileSync(file, buildSrt(cues));
        } else {
          throw new CliError(
            `--soft needs an .mkv or .mp4/.mov/.m4v output, got ${ext === "" ? "(no extension)" : ext}; ` +
              "rename the output or drop --soft to burn",
          );
        }
        if (codec === "ass") fs.writeFileSync(file, buildAss(cues, style));
        await runFfmpeg([
          "-i", video, "-i", file, "-map", "0", "-map", "1:0",
          "-c:v", "copy", "-c:a", "copy", "-c:s", codec, output,
        ]);
        return output;
      }
      const file = path.join(dir, "captions.ass");
      fs.writeFileSync(file, buildAss(cues, style));
      const fontsdir = font.fontsdir === undefined ? "" : `:fontsdir=${filterPath(font.fontsdir)}`;
      await runFfmpeg(["-i", video, "-vf", `ass=${filterPath(file)}${fontsdir}`, output]);
      return output;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
};