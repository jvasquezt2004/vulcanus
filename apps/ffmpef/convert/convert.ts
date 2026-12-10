/** --convert: turn a word-cue JSON file into an ASS subtitles file.
 *
 *   ffmpef words.json --convert words.ass
 *   ffmpef words.json --convert            writes words.ass next to the input
 *
 * The JSON format is the same one --caption --text takes: [{ text, start, end, refined? }, ...].
 * A file that does not match the pattern fails with an example of what it should look like.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { type Options, type Script } from "../src/shared";
import { applyCueOptions, buildAss, fontForLanguage, groupWords, parseWordCues } from "../caption/captions";

const ALIGNMENT = { bottom: 2, middle: 5, top: 8 } as const;

export const convert: Script = {
  name: "convert",
  description: 'Convert a word-cue JSON file ([{"text","start","end","refined"}]) to an ASS subtitles file.',
  usage:
    "--convert [FILE.ass] (default: <input stem>.ass); --font NAME; --size <pt> (default 28); " +
    "--position bottom|middle|top; --lang <code> picks a covering font; --offset <s>; " +
    "--max-lines <n>; --min-duration <s> (PlayRes 1920x1080)",
  async run(input: string, options: Options): Promise<string> {
    const cues = applyCueOptions(groupWords(parseWordCues(input)), options);
    const value = options.values("convert").at(-1);
    const parsed = path.parse(input);
    const output = typeof value === "string" ? value : path.join(parsed.dir, `${parsed.name}.ass`);
    const font = options.optional("font") ?? fontForLanguage(options.optional("lang")) ?? "Arial";
    const size = options.range("size", options.number("size", 28), 4, 300);
    const position = options.pick("position", ["bottom", "middle", "top"] as const, "bottom");
    fs.writeFileSync(
      output,
      buildAss(cues, { width: 1920, height: 1080, font, size, alignment: ALIGNMENT[position], karaoke: false, karaokeStyle: "line", pop: false }),
    );
    return output;
  },
};