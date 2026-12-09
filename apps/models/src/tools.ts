/** The model tools: the same names, arguments and results the Python `vulcanus` server had, now on
 * the Desert Ant Labs JavaScript SDK. Each tool validates its arguments here, in the server process,
 * then hands the model work to the pool (one worker process per model).
 *
 * Differences from the Python server, all from what the SDK offers:
 *  - enhance_speech has no `style` (Clear ships one model) and reports the target loudness instead of
 *    measuring the saved file;
 *  - classify_topics has no `english_only` (Gist ships one multilingual model);
 *  - detect_toxic_content has no `language` (Toxic's thresholds are language-independent);
 *  - create_video_clips is gone: Clips has no JavaScript package yet.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { z } from "zod";
import type { ToolContext } from "vulcanus-kit";
import { platformSupported, unsupportedPlatformMessage } from "./config.ts";
import { outputPath, writeJson, writePrivate, writeText } from "./files.ts";
import type { ModelName } from "./models/index.ts";
import { Pool } from "./pool.ts";

export interface ModelTool {
  name: string;
  description: string;
  args: z.ZodObject;
  result: z.ZodObject;
  run(args: any, ctx: ToolContext): Promise<Record<string, unknown>>;
}

const absolute = (description: string) =>
  z.string().refine((p) => path.isAbsolute(p), "path must be absolute").describe(description);
const optionalAbsolute = (description: string) =>
  z.string().refine((p) => path.isAbsolute(p), "path must be absolute").nullable().default(null).describe(description);

const AUDIO_FILE = absolute("Absolute path to the audio or video recording: wav, flac, mp3, ogg, m4a, mp4, webm... (anything but WAV needs ffmpeg)");
const OUT_PREFIX = optionalAbsolute("Absolute output path prefix without extension; default is next to the input file with its name");

/** The pool every tool shares; replaced in tests. */
export let pool = new Pool();
export function setPool(next: Pool) {
  pool = next;
}

function model<T>(name: ModelName, op: string, params: unknown, ctx: ToolContext): Promise<T> {
  if (!platformSupported()) throw new Error(unsupportedPlatformMessage());
  return pool.call<T>(name, op, params, ctx);
}

type Word = { text: string; start: number; end: number };
type Transcript = { text: string; words: Word[]; duration: number };

// ---------------------------------------------------------------- audio

const transcribeAudio: ModelTool = {
  name: "transcribe_audio",
  description:
    "Transcribe speech in an audio or video file (25 European languages) into a text file. For the time of every word use get_word_timestamps.",
  args: z.object({ audio_file: AUDIO_FILE, out: OUT_PREFIX }),
  result: z.object({
    text_file: z.string().describe("The transcription, as plain text"),
    duration: z.number().describe("Length of the recording, in seconds"),
    word_count: z.number().int(),
  }),
  async run(args, ctx) {
    const transcript = await model<Transcript>("voz", "transcribe", { file: args.audio_file }, ctx);
    const textFile = writeText(outputPath(args.audio_file, args.out, "_transcription.txt"), transcript.text);
    return { text_file: textFile, duration: transcript.duration, word_count: transcript.words.length };
  },
};

const getWordTimestamps: ModelTool = {
  name: "get_word_timestamps",
  description:
    "Get the time every word is spoken in an audio or video file. Saves a JSON file with each word and its start and end, corrected against the audio. The language is detected automatically.",
  args: z.object({
    audio_file: AUDIO_FILE,
    language: z
      .string()
      .nullable()
      .default(null)
      .describe(
        "Language spoken, as an ISO code. Leave it out and it is detected from the audio. Times are only refined for de, en, es, fr, it, ja, ko, pt and zh",
      ),
    out: OUT_PREFIX,
  }),
  result: z.object({
    timestamps_file: z.string().describe("JSON list of {text, start, end, refined} per word, in seconds"),
    word_count: z.number().int(),
    language: z.string().describe("The language the times were refined for"),
    language_detected: z.boolean().describe("True when the language was detected from the audio, False when it was given"),
    refined_count: z.number().int().describe("How many words had their times corrected against the audio"),
  }),
  async run(args, ctx) {
    const [transcript, detected] = await Promise.all([
      model<Transcript>("voz", "transcribe", { file: args.audio_file }, ctx),
      args.language ? null : model<{ language: string | null }>("ear", "identify", { file: args.audio_file }, ctx),
    ]);
    const language: string = args.language ?? detected?.language ?? "und"; // "und": none found, the times stay as they are
    const refined = await model<(Word & { refined: boolean })[]>(
      "align",
      "refine",
      { file: args.audio_file, words: transcript.words, language },
      ctx,
    );
    const file = writeJson(outputPath(args.audio_file, args.out, "_word_timestamps.json"), refined);
    return {
      timestamps_file: file,
      word_count: refined.length,
      language,
      language_detected: args.language === null,
      refined_count: refined.filter((w) => w.refined).length,
    };
  },
};

const detectLanguage: ModelTool = {
  name: "detect_language",
  description:
    "Detect the language being spoken in an audio file, getting the language and the confidence on that language. When reliable is false, take the result with caution.",
  args: z.object({ audio_file: AUDIO_FILE }),
  result: z.object({
    language: z.string().nullable().describe("The detected language on the audio, it may not detect any language"),
    confidence: z.number().describe("The confidence on the language detected"),
    reliable: z
      .boolean()
      .describe("Whether the answer is worth acting on: false when the top two candidates are too close, and for the Nordic languages"),
  }),
  async run(args, ctx) {
    const d = await model<{ language: string | null; confidence: number; isReliable: boolean }>(
      "ear",
      "identify",
      { file: args.audio_file },
      ctx,
    );
    return { language: d.language, confidence: d.confidence, reliable: d.isReliable };
  },
};

const identifySpeakers: ModelTool = {
  name: "identify_speakers",
  description:
    "Estimate who spoke when in an audio or video file, writing speaker turns to JSON and returning speaking totals. " +
    "Speaker labels do not identify people and the speaker count is an estimate; a short single-voice recording may yield no speakers. " +
    "This does not transcribe speech; use transcribe_audio or get_word_timestamps for words.",
  args: z.object({
    audio_file: AUDIO_FILE,
    min_speaker_share: z
      .number()
      .min(0)
      .max(1)
      .default(0.05)
      .describe(
        "Minimum fraction of recording duration spoken by a speaker, from 0 to 1; default 0.05 drops barely heard speakers that may be splits",
      ),
    out: OUT_PREFIX,
  }),
  result: z.object({
    turns_file: z.string().describe("Path to JSON list of turns, each with speaker, start and end in seconds"),
    speaker_count: z.number().int().describe("Estimated number of retained speakers"),
    duration: z.number().describe("Recording duration in seconds"),
    speakers: z
      .array(
        z.object({
          speaker: z.number().int().describe("Estimated speaker number, starting at 0 in order of first appearance"),
          speaking_seconds: z.number().describe("Sum of this speaker's turn durations in seconds"),
          share: z
            .number()
            .describe("Speaking seconds divided by recording duration; overlapping speakers can make shares sum to more than 1"),
        }),
      )
      .describe("Speaking seconds and recording share for each retained speaker"),
  }),
  async run(args, ctx) {
    const d = await model<{ turns: { speaker: number; start: number; end: number }[]; duration: number; speakerCount: number }>(
      "who",
      "diarize",
      { file: args.audio_file, minSpeakerShare: args.min_speaker_share },
      ctx,
    );
    const file = writeJson(outputPath(args.audio_file, args.out, "_speaker_turns.json"), d.turns);
    const totals = new Array<number>(d.speakerCount).fill(0);
    for (const t of d.turns) totals[t.speaker] = (totals[t.speaker] ?? 0) + (t.end - t.start);
    return {
      turns_file: file,
      speaker_count: d.speakerCount,
      duration: d.duration,
      speakers: totals.map((seconds, speaker) => ({ speaker, speaking_seconds: seconds, share: d.duration ? seconds / d.duration : 0 })),
    };
  },
};

const findFillerSounds: ModelTool = {
  name: "find_filler_sounds",
  description:
    "Find where filler sounds such as uh, um and hmm occur without a transcript; write their times and confidence to JSON and return a summary. " +
    "It does not identify which kind of filler occurred and was trained on English. For spoken words instead, use transcribe_audio or get_word_timestamps.",
  args: z.object({
    audio_file: AUDIO_FILE,
    bias: z
      .enum(["recall", "balanced", "precision"])
      .default("balanced")
      .describe(
        "recall: find more fillers but more false alarms, for manual review; balanced: default tradeoff; precision: fewer false alarms, for automatic cutting",
      ),
    out: OUT_PREFIX,
  }),
  result: z.object({
    fillers_file: z.string().describe("Path to JSON list of fillers with start and end in seconds and confidence from 0 to 1"),
    count: z.number().int().describe("Number of detected filler sounds"),
    duration: z.number().describe("Recording duration in seconds"),
    fillers_per_minute: z.number().describe("Detected fillers per minute of recording"),
    first_fillers: z
      .array(z.object({ start: z.number(), end: z.number(), confidence: z.number() }))
      .describe("First up to five detected fillers, in chronological order"),
  }),
  async run(args, ctx) {
    const d = await model<{ fillers: { start: number; end: number; confidence: number }[]; duration: number }>(
      "uhm",
      "detect",
      { file: args.audio_file, bias: args.bias },
      ctx,
    );
    const file = writeJson(outputPath(args.audio_file, args.out, "_filler_sounds.json"), d.fillers);
    return {
      fillers_file: file,
      count: d.fillers.length,
      duration: d.duration,
      fillers_per_minute: d.duration ? (d.fillers.length * 60) / d.duration : 0,
      first_fillers: d.fillers.slice(0, 5),
    };
  },
};

const enhanceSpeech: ModelTool = {
  name: "enhance_speech",
  description:
    "Clean up a speech recording: remove background noise and room echo, then normalize the loudness, and write the result as a new 48 kHz mono WAV next to the original. " +
    "Use it on meetings, calls, phone and laptop recordings before sharing or transcribing them. " +
    "It treats music and sound effects as noise and pulls them down, it does not separate overlapping speakers, and it does not transcribe; for words use transcribe_audio.",
  args: z.object({
    audio_file: AUDIO_FILE,
    loudness: z
      .enum(["podcast", "streaming", "broadcast", "off"])
      .default("podcast")
      .describe(
        "Loudness to normalize to: podcast is -19 LUFS (Apple Podcasts), streaming -14 (Spotify, YouTube), broadcast -23 (EBU R128); off keeps the level the model produced. Raising the level is capped at 9 dB so noise is not amplified: a very quiet recording ends below the target",
      ),
    strength: z
      .number()
      .min(0)
      .max(1)
      .default(1)
      .describe("How much of the cleanup to apply, from 0 (the original) to 1 (fully cleaned); lower it to keep more of the original sound"),
    out: OUT_PREFIX,
  }),
  result: z.object({
    enhanced_file: z.string().describe("Path to the cleaned recording: 48 kHz mono WAV, 16-bit"),
    duration: z.number().describe("Recording duration in seconds"),
    input_loudness_lufs: z.number().nullable().describe("Integrated loudness measured before normalizing, in LUFS; null when loudness is off"),
    target_loudness_lufs: z.number().nullable().describe("Loudness the output was normalized to, in LUFS; null when loudness is off"),
    true_peak_dbfs: z.number().nullable().describe("Highest level of the saved file in dBFS, between samples; null when loudness is off"),
  }),
  async run(args, ctx) {
    const out = outputPath(args.audio_file, args.out, "_enhanced.wav");
    const r = await model<{ duration: number; inputLufs: number | null; targetLufs: number | null; truePeakDbfs: number | null }>(
      "clear",
      "enhance",
      { file: args.audio_file, out, strength: args.strength, loudness: args.loudness },
      ctx,
    );
    return {
      enhanced_file: out,
      duration: r.duration,
      input_loudness_lufs: r.inputLufs,
      target_loudness_lufs: r.targetLufs,
      true_peak_dbfs: r.truePeakDbfs,
    };
  },
};

// ---------------------------------------------------------------- text

type Tongue = import("@desert-ant-labs/tongue").Tongue;
let tongue: Promise<Tongue> | null = null;

/** Tongue is arithmetic over a 2 MB table shipped in the package: no native core, so it runs here. */
function loadTongue() {
  tongue ??= import("@desert-ant-labs/tongue").then(async ({ Tongue, DesertAnt }) => {
    const key = process.env.DESERT_ANT_API_KEY?.trim();
    if (key) DesertAnt.configure({ apiKey: key });
    return await Tongue.load();
  });
  return tongue;
}

const detectTextLanguage: ModelTool = {
  name: "detect_text_language",
  description:
    "Identify the language of TEXT and return the best guess, reliability, ambiguity and ranked candidates. " +
    "Trust reliability rather than probability, especially for short text. For spoken audio use detect_language instead.",
  args: z.object({
    text: z.string().describe("Text whose language should be identified; blank or unreadable text produces an empty result."),
    top_k: z.number().int().min(1).max(84).default(3).describe("Maximum number of ranked language candidates to return, from 1 to 84."),
  }),
  result: z.object({
    language: z.string().nullable().describe("Best language guess, or null when there is no readable text."),
    reliability: z
      .enum(["confident", "likely", "tentative", "empty"])
      .describe("Evidence-based reliability: confident, likely, tentative, or empty. Prefer this to probability."),
    too_close_to_call: z.boolean().describe("Whether the two best candidates are too close to separate."),
    candidates: z
      .array(z.object({ language: z.string(), probability: z.number() }))
      .describe("Ranked language candidates, best first; empty when there is no readable text."),
  }),
  async run(args) {
    const d = (await loadTongue()).detect(args.text, { topK: args.top_k });
    return {
      language: d.language,
      reliability: d.reliability,
      too_close_to_call: d.isTooCloseToCall,
      candidates: d.candidates.map((c) => ({ language: c.language, probability: c.probability })),
    };
  },
};

const HEAD = z.object({
  label: z.string().describe("Content or target category label."),
  score: z.number().describe("Model score from 0 to 1."),
  flagged: z.boolean().describe("Whether the category meets its threshold."),
});

const detectToxicContent: ModelTool = {
  name: "detect_toxic_content",
  description:
    "Triage text for hateful, abusive or threatening content, returning content scores and flagged targets. " +
    "This is triage, not a verdict: do not use it alone to remove content. Quoted hate, news and counter-speech can flag; " +
    "false positives are high in some non-English languages. Text is cut at 128 tokens. " +
    "Supported languages: en, de, fr, nl, pt, es, it, pl, da, sv, fi, hu, cs, sk, sl, hr, bg, el, ro, lt, lv, et, ga.",
  args: z.object({ text: z.string().describe("Text to assess; only the first 128 model tokens are considered.") }),
  result: z.object({
    flagged: z.boolean().describe("Whether any content category was flagged."),
    content: z.array(HEAD).describe("Scores and flags for HATEFUL, ABUSIVE and THREAT."),
    targets: z.array(HEAD).describe("Flagged target categories only; empty unless HATEFUL was flagged."),
  }),
  async run(args, ctx) {
    return await model("toxic", "analyze", { text: args.text }, ctx);
  },
};

export const REDACT_LABELS = [
  "GIVEN_NAME", "SURNAME", "STREET_NAME", "BUILDING_NUMBER", "SECONDARY_ADDRESS", "CITY", "STATE", "ZIP_CODE", "EMAIL",
  "PHONE", "CREDIT_CARD", "BANK_ACCOUNT", "ROUTING_NUMBER", "IP_ADDRESS", "URL", "GOVERNMENT_ID", "PASSPORT",
  "DRIVERS_LICENSE", "TAX_ID", "SSN", "IMEI", "ORG",
] as const;

const redactPersonalData: ModelTool = {
  name: "redact_personal_data",
  description:
    "Replace detected personal data with placeholders and return redacted text, output files and counts. " +
    "The mapping file contains REAL personal data; protect it and use restore_personal_data to restore placeholders. " +
    "Detection can miss or mislabel data: review before relying on it for compliance. " +
    "Do not use this when no personal-data redaction is needed.",
  args: z
    .object({
      text: z.string().nullable().default(null).describe("Text to redact; provide exactly one of text and text_file."),
      text_file: optionalAbsolute("Absolute path to a UTF-8 text file to redact; provide exactly one of text and text_file."),
      min_confidence: z.number().min(0).max(1).default(0.6).describe("Minimum model confidence, from 0 to 1; default 0.6."),
      labels: z
        .array(z.enum(REDACT_LABELS))
        .nullable()
        .default(null)
        .describe(`Optional labels to redact: ${REDACT_LABELS.join(", ")}. Default: all except ORG.`),
      out: optionalAbsolute(
        "Absolute output path prefix without extension; defaults next to text_file or to a private temporary directory for inline text.",
      ),
    })
    .refine((a) => (a.text === null) !== (a.text_file === null), "Provide exactly one of text or text_file"),
  result: z.object({
    redacted_text: z.string().describe("Text with detected personal data replaced by placeholders."),
    text_file: z.string().describe("Absolute path to the redacted UTF-8 text file."),
    mapping_file: z.string().describe("Absolute path to the JSON mapping, which contains real personal data."),
    counts: z.record(z.string(), z.number().int()).describe("Number of replacements per detected label."),
  }),
  async run(args, ctx) {
    const text: string = args.text ?? fs.readFileSync(args.text_file, "utf8");
    const r = await model<{ redactedText: string; items: { label: string; original: string; placeholder: string; confidence: number; start: number; end: number }[] }>(
      "redact",
      "redact",
      { text, minConfidence: args.min_confidence, labels: args.labels },
      ctx,
    );
    const prefix: string =
      args.out ??
      (args.text_file
        ? args.text_file.slice(0, args.text_file.length - path.extname(args.text_file).length)
        : path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vulcanus-redact-")), "text"));
    const textFile = writeText(path.resolve(`${prefix}_redacted.txt`), r.redactedText);
    const mapping = Object.fromEntries(r.items.map(({ placeholder, ...rest }) => [placeholder, rest]));
    const mappingFile = writePrivate(path.resolve(`${prefix}_mapping.json`), JSON.stringify(mapping, null, 2));
    const counts: Record<string, number> = {};
    for (const item of r.items) counts[item.label] = (counts[item.label] ?? 0) + 1;
    return { redacted_text: r.redactedText, text_file: textFile, mapping_file: mappingFile, counts };
  },
};

const PLACEHOLDER = /\[[A-Z][A-Z_]*_[0-9]+\]/g;

const restorePersonalData: ModelTool = {
  name: "restore_personal_data",
  description:
    "Restore personal data placeholders in text using a mapping produced by redact_personal_data; " +
    "returns the restored text and replaced and unmapped placeholders. Do not use on text that must remain redacted. " +
    "The mapping and restored text contain real personal data.",
  args: z.object({
    text: z.string().describe("Text containing placeholders such as [EMAIL_1], for example an LLM reply."),
    mapping_file: absolute("Absolute path to the mapping JSON written by redact_personal_data; it contains real personal data."),
  }),
  result: z.object({
    restored_text: z.string().describe("Text with mapped placeholders replaced by their original values."),
    replaced: z.array(z.string()).describe("Distinct mapped placeholders replaced, in order of appearance."),
    unmapped: z.array(z.string()).describe("Distinct placeholder-shaped strings with no mapping, in order of appearance."),
  }),
  async run(args) {
    const mapping = JSON.parse(fs.readFileSync(args.mapping_file, "utf8")) as Record<string, { original: string }>;
    const replaced = new Set<string>();
    const unmapped = new Set<string>();
    const restored = (args.text as string).replace(PLACEHOLDER, (placeholder) => {
      const entry = Object.hasOwn(mapping, placeholder) ? mapping[placeholder] : undefined;
      if (!entry) {
        unmapped.add(placeholder);
        return placeholder;
      }
      replaced.add(placeholder);
      return entry.original;
    });
    return { restored_text: restored, replaced: [...replaced], unmapped: [...unmapped] };
  },
};

const suggestEmoji: ModelTool = {
  name: "suggest_emoji",
  description:
    "Suggest emoji for a short task, calendar entry or message, returning ranked emoji and confidence scores. " +
    "Do not use for language identification; use detect_text_language instead.",
  args: z.object({
    text: z.string().describe("Short task, calendar entry or message to suggest emoji for; blank text returns no suggestions."),
    limit: z.number().int().min(1).max(20).default(3).describe("Maximum number of emoji suggestions to return, from 1 to 20."),
    skin_tone: z
      .enum(["light", "medium_light", "medium", "medium_dark", "dark"])
      .nullable()
      .default(null)
      .describe("Optional skin tone: light, medium_light, medium, medium_dark or dark; only affects applicable emoji."),
  }),
  result: z.object({
    suggestions: z
      .array(
        z.object({
          emoji: z.string().describe("Suggested emoji, with the requested skin tone when applicable."),
          confidence: z.number().describe("Model score from 0 to 1, a share of the distribution over all emoji."),
        }),
      )
      .describe("Emoji suggestions in descending confidence order; empty for blank text."),
  }),
  async run(args, ctx) {
    const suggestions = await model<{ emoji: string; confidence: number }[]>(
      "emo",
      "suggest",
      { text: args.text, limit: args.limit, skinTone: args.skin_tone },
      ctx,
    );
    return { suggestions: suggestions.map((s) => ({ emoji: s.emoji, confidence: s.confidence })) };
  },
};

const classifyTopics: ModelTool = {
  name: "classify_topics",
  description:
    "Classify a short text into a fixed taxonomy of 36 topics (101 languages), returning names, slugs and scores. For many posts describing a channel, use summarize_channel_topics instead.",
  args: z.object({
    text: z.string().describe("Short text or title to classify; short titles work best."),
    top_k: z.number().int().min(1).max(36).default(3).describe("Maximum number of topics to return, from 1 to 36."),
    threshold: z
      .number()
      .min(0)
      .max(1)
      .nullable()
      .default(null)
      .describe("Minimum score from 0 to 1; null uses the model threshold. The best topic is always returned."),
  }),
  result: z.object({
    topics: z
      .array(
        z.object({
          slug: z.string().describe("Topic identifier from the fixed taxonomy."),
          name: z.string().describe("Human-readable topic name."),
          score: z.number().describe("Independent topic probability from 0 to 1, not a share."),
        }),
      )
      .describe("Matching topics, best score first."),
  }),
  async run(args, ctx) {
    const topics = await model<{ slug: string; name: string; score: number }[]>(
      "gist",
      "classify",
      { text: args.text, topK: args.top_k, threshold: args.threshold },
      ctx,
    );
    return { topics: topics.map((t) => ({ slug: t.slug, name: t.name, score: t.score })) };
  },
};

const summarizeChannelTopics: ModelTool = {
  name: "summarize_channel_topics",
  description:
    "Summarize the topics of a channel from many post titles, returning topic shares and post counts. Fewer than min_posts returns an empty list. For one short text use classify_topics.",
  args: z
    .object({
      posts: z.array(z.string()).describe("Post titles or short texts in any order."),
      timestamps_millis: z
        .array(z.number())
        .nullable()
        .default(null)
        .describe("Optional Unix timestamps in milliseconds, one per post, for recency weighting."),
      top_n: z.number().int().min(1).max(36).default(5).describe("Maximum number of topics to return, from 1 to 36."),
      min_posts: z.number().int().min(1).default(3).describe("Minimum number of posts required to produce a summary."),
      half_life_days: z
        .number()
        .positive()
        .nullable()
        .default(null)
        .describe("Optional positive recency half-life in days; requires timestamps to affect weights."),
    })
    .refine((a) => a.timestamps_millis === null || a.timestamps_millis.length === a.posts.length, {
      message: "timestamps_millis must have the same length as posts",
      path: ["timestamps_millis"],
    }),
  result: z.object({
    topics: z
      .array(
        z.object({
          slug: z.string().describe("Topic identifier from the fixed taxonomy."),
          name: z.string().describe("Human-readable topic name, or the slug if unavailable."),
          share: z.number().describe("Fraction of total topical weight, from 0 to 1."),
          post_count: z.number().int().describe("Number of posts with a topic probability of at least 0.15."),
        }),
      )
      .describe("Channel topics ordered by share; topics below 5% are omitted."),
  }),
  async run(args, ctx) {
    if (args.posts.length < args.min_posts) return { topics: [] };
    const topics = await model<unknown[]>(
      "gist",
      "channel",
      {
        posts: args.posts,
        timestampsMillis: args.timestamps_millis,
        topN: args.top_n,
        minPosts: args.min_posts,
        halfLifeDays: args.half_life_days,
      },
      ctx,
    );
    return { topics };
  },
};

// ---------------------------------------------------------------- image

const BOX = z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() });
const DETECTION = z.object({ label: z.string(), confidence: z.number(), box: BOX });

const analyzePhoto: ModelTool = {
  name: "analyze_photo",
  description:
    "Analyze a photo's content, quality, faces and sensitive tags; save the full analysis and return a compact summary. " +
    "Keep-or-delete tags are the least reliable and are suggestions only; use strict for automatic decisions. " +
    "For nudity review use check_image_safety; for crops use suggest_photo_crop.",
  args: z.object({
    image_file: absolute("Absolute path to the input image."),
    parts: z
      .array(z.enum(["photo", "layout", "faces", "sharpness"]))
      .default(["photo", "layout", "faces", "sharpness"])
      .describe(
        "Parts to compute: photo runs photo tagging; layout runs photo plus layout; faces runs detection and per-face models; sharpness runs a separate model. Tags needing an omitted part are ABSENT, not false.",
      ),
    max_faces: z.number().int().min(0).default(20).describe("Maximum number of faces to analyze."),
    strictness: z.enum(["recommended", "strict"]).default("recommended").describe("Tag cutoff: recommended is 0.5, strict is 0.9."),
    out: optionalAbsolute("Absolute output path prefix without extension; defaults to the image path without extension."),
  }),
  result: z.object({
    analysis_file: z.string().describe("Path to the complete analysis JSON."),
    kind: z.string().nullable().describe("Photo type, or null if photo was omitted."),
    top_tags: z.array(z.string()).describe("Up to 20 highest-confidence tags at or above the selected cutoff."),
    scores: z
      .object({ aesthetic: z.number(), keeper: z.number(), cover: z.number() })
      .nullable()
      .describe("Aesthetic, keeper, and cover percentiles from 0 to 1, or null if unavailable."),
    rotation: z.number().int().nullable().describe("Clockwise correction in degrees, or null if none detected or unavailable."),
    face_count: z.number().int().nullable().describe("Number of detected faces, or null if faces were omitted."),
    face_tags: z.array(z.array(z.string())).nullable().describe("Per-face tags at or above the selected cutoff, or null if faces were omitted."),
    people: z.array(DETECTION).nullable().describe("People detections with confidence and bounding boxes as image fractions; null if layout omitted."),
    pets: z.array(DETECTION).nullable().describe("Pet detections with confidence and bounding boxes as image fractions; null if layout omitted."),
    sensitive: z.boolean().nullable().describe("Whether the sensitive tag clears the cutoff, or null if not computed."),
    blurry: z.boolean().nullable().describe("Whether the blurry tag clears the cutoff, or null if not computed."),
  }),
  async run(args, ctx) {
    const out = outputPath(args.image_file, args.out, "_analysis.json");
    const summary = await model<Record<string, unknown>>(
      "eye",
      "analyze",
      { file: args.image_file, parts: args.parts, maxFaces: args.max_faces, strictness: args.strictness, out },
      ctx,
    );
    return { analysis_file: out, ...summary };
  },
};

const findDuplicatePhotos: ModelTool = {
  name: "find_duplicate_photos",
  description:
    "Find groups of near-duplicate photos and the best photo to keep in each; optionally restrict matches by capture time. For a single photo's detailed tags use analyze_photo.",
  args: z
    .object({
      image_files: z.array(absolute("Absolute path to a photo.")).min(2).describe("At least two absolute paths to photos to compare."),
      capture_times: z
        .array(z.number())
        .nullable()
        .default(null)
        .describe("Capture timestamps in seconds, one per image in the same order; restricts groups to nearby capture times."),
    })
    .refine((a) => a.capture_times === null || a.capture_times.length === a.image_files.length, {
      message: "capture_times must have one timestamp per image",
      path: ["capture_times"],
    }),
  result: z.object({
    groups: z
      .array(
        z.object({
          files: z.array(z.string()).describe("Near-duplicate absolute paths ordered best first."),
          keep: z.string().describe("Best photo to keep from this group."),
        }),
      )
      .describe("Near-duplicate groups, each ordered best first."),
    ungrouped: z.array(z.string()).describe("Input paths not in a duplicate group, in input order."),
  }),
  async run(args, ctx) {
    const files: string[] = args.image_files;
    const groups = await model<number[][]>("eye", "duplicates", { files, captureTimes: args.capture_times }, ctx);
    const grouped = new Set(groups.flat());
    return {
      groups: groups.map((g) => ({ files: g.map((i) => files[i]!), keep: files[g[0]!]! })),
      ungrouped: files.filter((_, i) => !grouped.has(i)),
    };
  },
};

const suggestPhotoCrop: ModelTool = {
  name: "suggest_photo_crop",
  description:
    "Suggest an aspect-ratio crop as fractional and pixel coordinates, optionally saving the cropped image. For a full photo analysis use analyze_photo.",
  args: z.object({
    image_file: absolute("Absolute path to the input image."),
    aspect: z.number().positive().finite().describe("Requested width divided by height, e.g. 1 for square or 1.7778 for 16:9; must be positive."),
    output_file: optionalAbsolute("Optional absolute path for saving the cropped image; omitted means no image is written."),
  }),
  result: z.object({
    aspect: z.number().describe("Requested width-to-height aspect ratio; selected crop may be within 10% of it."),
    fractions: BOX.describe("Crop edges as fractions of the upright image, with origin at top left."),
    pixels: BOX.describe("Crop edges in pixels of the upright image, with exclusive right and bottom edges."),
    output_file: z.string().nullable().describe("Path to the saved crop, or null when not requested."),
  }),
  async run(args, ctx) {
    const r = await model<{ fractions: unknown; pixels: unknown }>(
      "eye",
      "crop",
      { file: args.image_file, aspect: args.aspect, outputFile: args.output_file },
      ctx,
    );
    return { aspect: args.aspect, fractions: r.fractions, pixels: r.pixels, output_file: args.output_file };
  },
};

const checkImageSafety: ModelTool = {
  name: "check_image_safety",
  description:
    "Score nudity and sexual content for review or blurring, not a final verdict; scores are not calibrated probabilities. For broader sensitive tags such as weapons use analyze_photo.",
  args: z.object({
    image_file: absolute("Absolute path to the input image."),
    threshold: z.number().min(0).max(1).default(0.5).describe("Decision score threshold from 0 to 1, inclusive."),
    policy: z
      .enum(["standard", "allow_topless"])
      .default("standard")
      .describe("standard considers all regions; allow_topless excludes nipples alone while still considering genitals, buttocks, nudity and sex acts."),
    quality: z
      .enum(["fast", "balanced", "accurate"])
      .default("accurate")
      .describe("Crop count and cost: fast uses 1, balanced 4, accurate 8; more crops cost more and may miss less."),
  }),
  result: z.object({
    score: z.number().describe("Highest relevant region decision score from 0 to 1, not a calibrated probability."),
    nsfw: z.boolean().describe("Whether the score meets or exceeds the threshold."),
    regions: z
      .object({ nipples: z.number(), genitals: z.number(), buttocks: z.number(), nude: z.number(), sex_act: z.number() })
      .describe("Five region scores from 0 to 1: nipples, genitals, buttocks, nude, sex_act; not calibrated probabilities."),
  }),
  async run(args, ctx) {
    return await model(
      "moderator",
      "analyze",
      { file: args.image_file, threshold: args.threshold, policy: args.policy, quality: args.quality },
      ctx,
    );
  },
};

export const TOOLS: ModelTool[] = [
  // audio
  transcribeAudio, getWordTimestamps, detectLanguage, identifySpeakers, findFillerSounds, enhanceSpeech,
  // text
  detectTextLanguage, detectToxicContent, redactPersonalData, restorePersonalData, suggestEmoji, classifyTopics, summarizeChannelTopics,
  // image
  analyzePhoto, findDuplicatePhotos, suggestPhotoCrop, checkImageSafety,
];

export const INSTRUCTIONS =
  "Models that run on this machine: audio and video (transcription, word times, speakers, fillers, language, speech cleanup), " +
  "text (language, toxicity, personal data, topics, emoji) and images (photo analysis, crops, duplicates, safety)";
