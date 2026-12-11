/** Shared caption helpers: SRT and JSON word-cue parsing, cue post-processing, ASS/SRT writing
 *  and per-language font selection. Used by the --caption and --convert scripts. */
import * as fs from "node:fs";
import { CliError, type Options } from "../src/shared";

/** One timed word (the --text JSON format: text/start/end, optional refined flag). */
export interface Word {
  text: string;
  start: number;
  end: number;
}

/** A subtitle cue: a display window, its text (lines joined by "\n") and its words when timed. */
export interface Cue {
  start: number;
  end: number;
  text: string;
  words: Word[];
}

/** A gap wider than this between two words starts a new cue. */
const WORD_GAP = 0.5;

/** The example shown when a word-cue file does not match the expected pattern. */
const EXAMPLE = `[
  { "text": "¿Le", "start": -0.096, "end": 0.113, "refined": true },
  { "text": "abrirías", "start": 0.131, "end": 0.616, "refined": true },
  { "text": "la", "start": 0.630, "end": 0.768, "refined": true }
]`;

function wordCueError(file: string, reason: string): CliError {
  return new CliError(`${file}: ${reason}. Expected a JSON array like:\n${EXAMPLE}`);
}

/** Parse a JSON word-cue file: [{ text, start, end, refined? }, ...], sorted by start time.
 *  Anything else throws with an example of the expected pattern. */
export function parseWordCues(file: string): Word[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    throw new CliError(`word-cue file not found: ${file}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw wordCueError(file, `not valid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!Array.isArray(data)) throw wordCueError(file, "the top level is not an array");
  const words: Word[] = [];
  data.forEach((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw wordCueError(file, `entry ${index} is not an object`);
    }
    const record = entry as Record<string, unknown>;
    const { text: wordText, start, end } = record;
    if (typeof wordText !== "string" || wordText.trim() === "") {
      throw wordCueError(file, `entry ${index} has no non-empty "text" string`);
    }
    if (typeof start !== "number" || !Number.isFinite(start)) {
      throw wordCueError(file, `entry ${index} has no numeric "start"`);
    }
    if (typeof end !== "number" || !Number.isFinite(end)) {
      throw wordCueError(file, `entry ${index} has no numeric "end"`);
    }
    words.push({ text: wordText, start, end });
  });
  if (words.length === 0) throw wordCueError(file, "the array is empty");
  return words.sort((a, b) => a.start - b.start);
}

const SRT_TIME = /(\d{1,2}):(\d{2}):(\d{2})[,./](\d{1,3})/;

function srtTimeToSeconds(token: string): number | undefined {
  const match = SRT_TIME.exec(token);
  if (!match) return undefined;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4].padEnd(3, "0")) / 1000;
}

/** Parse an SRT file into cues (text lines kept, words split for wrapping). */
export function parseSrt(file: string): Cue[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    throw new CliError(`subtitle file not found: ${file}`);
  }
  const cues: Cue[] = [];
  for (const block of text.replace(/^\uFEFF/, "").split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).map((line) => line.trim());
    const timing = lines.findIndex((line) => line.includes("-->"));
    if (timing === -1) continue;
    const [from, to] = lines[timing]!.split("-->");
    const start = from === undefined ? undefined : srtTimeToSeconds(from);
    const end = to === undefined ? undefined : srtTimeToSeconds(to);
    if (start === undefined || end === undefined) continue; // not a timing line we understand
    const body = lines.slice(timing + 1).filter((line) => line !== "");
    if (body.length === 0) continue;
    cues.push({
      start,
      end,
      text: body.join("\n"),
      words: body.flatMap((line) => line.split(/\s+/).filter(Boolean)).map((word, index, all) => ({
        text: word,
        start: start + ((end - start) * index) / all.length,
        end: start + ((end - start) * (index + 1)) / all.length,
      })),
    });
  }
  return cues;
}

/** Group word cues into display cues: a gap wider than WORD_GAP starts a new one. */
export function groupWords(words: Word[]): Cue[] {
  const cues: Cue[] = [];
  let current: Word[] = [];
  const flush = (): void => {
    if (current.length === 0) return;
    cues.push({
      start: current[0]!.start,
      end: current.at(-1)!.end,
      text: current.map((word) => word.text).join(" "),
      words: current,
    });
    current = [];
  };
  for (const word of words) {
    if (current.length > 0 && word.start - current.at(-1)!.end > WORD_GAP) flush();
    current.push(word);
  }
  flush();
  return cues;
}

/** Apply --offset, --min-duration and --max-lines to cues, in that order. */
export function applyCueOptions(cues: Cue[], options: Options): Cue[] {
  let result = cues;
  const offset = options.range("offset", options.number("offset", 0), -3600, 3600);
  if (offset !== 0) {
    result = result.map((cue) => ({
      ...cue,
      start: Math.max(0, cue.start + offset),
      end: Math.max(0, cue.end + offset),
    }));
  }
  const minDuration = options.range("min-duration", options.number("min-duration", 0), 0, 600);
  if (minDuration > 0) {
    result = result.map((cue, index) => {
      let end = cue.end;
      if (end - cue.start < minDuration) end = cue.start + minDuration;
      const next = result[index + 1];
      if (next !== undefined && end > next.start) end = Math.max(cue.start, next.start);
      return { ...cue, end };
    });
  }
  const maxLines = options.number("max-lines", 0);
  if (maxLines > 0 && (!Number.isInteger(maxLines) || maxLines > 10)) {
    throw new CliError(`--max-lines must be a whole number up to 10, got ${maxLines}`);
  }
  if (maxLines > 0) {
    result = result.map((cue) => {
      const words = (cue.words.length > 0 ? cue.words.map((word) => word.text) : cue.text.split(/\s+/)).filter(Boolean);
      if (words.length > maxLines) {
        // Split into maxLines chunks as evenly as possible.
        const per = Math.ceil(words.length / maxLines);
        const chunks: string[] = [];
        for (let i = 0; i < words.length; i += per) chunks.push(words.slice(i, i + per).join(" "));
        return { ...cue, text: chunks.join("\n") };
      }
      return cue;
    });
  }
  return result;
}

/** Fonts that cover each non-Latin script, for --lang when --font is not given. */
const LANG_FONTS: Record<string, string> = {
  ko: "NanumGothic",
  ja: "Noto Sans CJK JP",
  zh: "Noto Sans CJK SC",
  hi: "Noto Sans Devanagari",
  mr: "Noto Sans Devanagari",
  ne: "Noto Sans Devanagari",
  ar: "Noto Naskh Arabic",
  fa: "Noto Naskh Arabic",
  ur: "Noto Naskh Arabic",
  he: "Noto Sans Hebrew",
  th: "Noto Sans Thai",
  // Cyrillic and Greek: DejaVu Sans covers both (the style fonts are mostly Latin-only).
  ru: "DejaVu Sans",
  uk: "DejaVu Sans",
  be: "DejaVu Sans",
  bg: "DejaVu Sans",
  sr: "DejaVu Sans",
  mk: "DejaVu Sans",
  kk: "DejaVu Sans",
  el: "DejaVu Sans",
};

/** Latin-script languages: the caption style's own font covers them, so --lang changes nothing. */
const LATIN_LANGS = new Set(
  (
    "af ca cs cy da de en eo es et eu fi fil fr ga gl hr hu id is it lb lt lv ms mt nb nl nn no pl pt " +
    "ro sk sl sq sv sw tl tr vi az uz ha yo zu xh so ig"
  ).split(" "),
);

/** The font for a language code (or a tag like "pt-BR"); undefined for no language or a Latin-script
 *  one (the style's font is used), an error for an unknown one. */
export function fontForLanguage(lang: string | undefined): string | undefined {
  if (lang === undefined) return undefined;
  const primary = lang.toLowerCase().split(/[-_]/)[0]!;
  if (LATIN_LANGS.has(primary)) return undefined;
  // Traditional Chinese (Taiwan, Hong Kong, Macau, or the Hant script tag) needs the TC glyphs.
  if (primary === "zh" && /[-_](tw|hk|mo|hant)\b/i.test(lang)) return "Noto Sans CJK TC";
  const font = LANG_FONTS[primary];
  if (font === undefined) {
    throw new CliError(`--lang ${JSON.stringify(lang)} has no known font; pass --font NAME instead`);
  }
  return font;
}

/** How the caption track is styled (ASS v4+). */
export interface AssStyle {
  width: number;
  height: number;
  font: string;
  size: number;
  /** libass Alignment: 2 bottom, 5 middle, 8 top. */
  alignment: 2 | 5 | 8;
  karaoke: boolean;
  karaokeStyle: "line" | "word";
  pop: boolean;
  bold: boolean;
  /** Outline width; with borderStyle 3 this is the box padding. */
  outline: number;
  shadow: number;
  spacing: number;
  /** 1 = outline + shadow, 3 = opaque box (filled with outlineColour). */
  borderStyle: 1 | 3;
  /** Text color (&HBBGGRR& for ASS). */
  primary: string;
  /** Outline color, or the box fill when borderStyle is 3. */
  outlineColour: string;
  uppercase: boolean;
}

/** A caption look: the base styling --style selects. Karaoke (--karaoke) layers on top. */
export interface CaptionStylePreset extends Omit<AssStyle, "width" | "height" | "font" | "size" | "alignment" | "karaoke" | "karaokeStyle" | "pop"> {
  /** Default font when neither --font nor --lang is given (catalog fonts download on demand). */
  font?: string;
}

/** The five base looks; the words-per-word effects come from --karaoke/--animate. */
export const STYLE_PRESETS: Record<string, CaptionStylePreset> = {
  // Clean white text with a thin outline and a soft shadow: the safe default.
  minimal: { font: "Arial", bold: false, outline: 1, shadow: 1, spacing: 0, borderStyle: 1, primary: "&H00FFFFFF&", outlineColour: "&H00000000", uppercase: false },
  // The heavy-impact look: tall condensed caps (Anton) with a thick black outline.
  bold: { font: "Anton", bold: false, outline: 4, shadow: 2, spacing: 1, borderStyle: 1, primary: "&H00FFFFFF&", outlineColour: "&H00000000", uppercase: true },
  // White text over a solid dark box behind each line.
  boxed: { font: "Poppins", bold: false, outline: 8, shadow: 0, spacing: 0, borderStyle: 3, primary: "&H00FFFFFF&", outlineColour: "&H00000000", uppercase: false },
  // Cinema style: no outline, just a soft drop shadow.
  shadow: { font: "Arial", bold: false, outline: 0, shadow: 3, spacing: 0, borderStyle: 1, primary: "&H00FFFFFF&", outlineColour: "&H00000000", uppercase: false },
  // Retro terminal: pixel font, green text, all caps.
  retro: { font: "Press Start 2P", bold: false, outline: 0, shadow: 2, spacing: 0, borderStyle: 1, primary: "&H0000FF00&", outlineColour: "&H00000000", uppercase: true },
};

/** The --style values, in help order. */
export const STYLES = Object.keys(STYLE_PRESETS) as [keyof typeof STYLE_PRESETS, ...(keyof typeof STYLE_PRESETS)[]];

const KARAOKE_PAST = "&H00FFFFFF&"; // white
const KARAOKE_ACTIVE = "&H0000FFFF&"; // yellow (ASS colors are BBGGRR)
const KARAOKE_FUTURE = "&H00808080&"; // grey

function assTime(seconds: number): string {
  const t = Math.max(0, seconds);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  const cs = Math.round((t - Math.floor(t)) * 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(Math.min(cs, 99)).padStart(2, "0")}`;
}

function srtTime(seconds: number): string {
  const t = Math.max(0, seconds);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  const ms = Math.round((t - Math.floor(t)) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(Math.min(ms, 999)).padStart(3, "0")}`;
}

function escapeAss(text: string): string {
  return text.replace(/[{}]/g, (brace) => (brace === "{" ? "(" : ")")).replace(/\n/g, "\\N");
}

const POP_IN = "{\\fscx70\\fscy70\\t(0,150,\\fscx100\\fscy100)}";

/** One Dialogue line showing the whole cue, the active word emphasised at index `active`. */
function wordEventText(cue: Cue, active: number, pop: boolean, uppercase: boolean): string {
  const upper = (text: string): string => (uppercase ? text.toUpperCase() : text);
  return cue.words
    .map((word, index) => {
      const text = escapeAss(upper(word.text));
      if (index < active) return `{\\c${KARAOKE_PAST}}${text}`;
      if (index === active) {
        return pop
          ? `{\\c${KARAOKE_ACTIVE}\\b1\\fscx80\\fscy80\\t(0,150,\\fscx130\\fscy130)}${text}`
          : `{\\c${KARAOKE_ACTIVE}\\b1\\fscx130\\fscy130}${text}`;
      }
      return `{\\c${KARAOKE_FUTURE}}${text}`;
    })
    .join(" ");
}

/** Render cues as an ASS v4+ document. */
export function buildAss(cues: Cue[], style: AssStyle): string {
  const lines = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${style.width}`,
    `PlayResY: ${style.height}`,
    "WrapStyle: 2", // cues are wrapped here; libass must not rewrap
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${style.font},${style.size},${style.karaoke ? KARAOKE_PAST : style.primary},${style.karaoke ? KARAOKE_FUTURE : style.primary},${style.outlineColour},&H80000000,${style.bold ? -1 : 0},0,0,0,100,100,${style.spacing},0,${style.borderStyle},${style.outline},${style.shadow},${style.alignment},20,20,40,1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const dialogue = (start: number, end: number, text: string): void => {
    lines.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Default,,0,0,0,,${text}`);
  };
  const upper = (text: string): string => (style.uppercase ? text.toUpperCase() : text);
  for (const cue of cues) {
    const words = cue.words.length > 0 ? cue.words : [];
    if (!style.karaoke || words.length === 0) {
      const text = escapeAss(upper(cue.text));
      dialogue(cue.start, cue.end, style.pop ? `${POP_IN}${text}` : text);
      continue;
    }
    if (style.karaokeStyle === "word") {
      // One event per word spanning until the next word starts: the active word is scaled and
      // emboldened, past words stay white, upcoming ones grey.
      words.forEach((word, index) => {
        const next = words[index + 1];
        const end = Math.max(word.start + 0.01, next?.start ?? cue.end);
        dialogue(word.start, end, wordEventText(cue, index, style.pop, style.uppercase));
      });
      continue;
    }
    // Classic karaoke: \k tags time each word, primary colour for past/active, secondary upcoming.
    const tagged = words
      .map((word) => `{\\k${Math.max(1, Math.round((word.end - word.start) * 100))}}${escapeAss(upper(word.text))}`)
      .join(" ");
    dialogue(cue.start, cue.end, style.pop ? `${POP_IN}${tagged}` : tagged);
  }
  return `${lines.join("\n")}\n`;
}

/** Render cues as an SRT document. */
export function buildSrt(cues: Cue[]): string {
  return `${cues.map((cue, index) => `${index + 1}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n${cue.text}`).join("\n\n")}\n`;
}