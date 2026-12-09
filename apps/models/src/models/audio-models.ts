/** The audio models: Voz (speech to text), Ear (spoken language), Align (word times), Who (speakers),
 * Uhm (filler sounds), Clear (speech cleanup). Each is loaded in its own worker process.
 */
import * as fs from "node:fs";
import { decodeAudio, wav16 } from "../audio.ts";
import { writeBytes } from "../files.ts";
import { configure, type ModelModule } from "./types.ts";

const minutes = (seconds: number) => (seconds / 60).toFixed(1);

export const voz: ModelModule = {
  async load() {
    const { Voz, DesertAnt } = await import("@desert-ant-labs/voz");
    configure(DesertAnt);
    const ort = await import("onnxruntime-node");
    const model = await Voz.load({ ort });
    // A transcript per file version: asking for the text and then for the word times runs the model once.
    const cache = new Map<string, { text: string; words: { text: string; start: number; end: number }[]; duration: number }>();
    return {
      async transcribe({ file }: { file: string }, progress) {
        const stat = fs.statSync(file);
        const key = `${file}:${stat.mtimeMs}:${stat.size}`;
        const cached = cache.get(key);
        if (cached) return cached;
        const audio = await decodeAudio(file, 16000);
        const total = audio.samples.length / audio.sampleRate;
        const result = await model.transcribe(
          { samples: audio.samples, sampleRate: audio.sampleRate },
          { onProgress: (fraction) => progress(fraction * total, total, `Transcribed ${minutes(fraction * total)} of ${minutes(total)} min`) },
        );
        const transcript = {
          text: result.text,
          words: result.words.map((w) => ({ text: w.text, start: w.start, end: w.end })),
          duration: result.duration,
        };
        cache.set(key, transcript);
        if (cache.size > 4) cache.delete(cache.keys().next().value!);
        return transcript;
      },
    };
  },
};

export const ear: ModelModule = {
  async load() {
    const { Ear, DesertAnt } = await import("@desert-ant-labs/ear/native");
    configure(DesertAnt);
    const model = await Ear.load();
    return {
      async identify({ file }: { file: string }) {
        const audio = await decodeAudio(file, 16000);
        return await model.identify(audio.samples, audio.sampleRate);
      },
    };
  },
};

export const align: ModelModule = {
  async load() {
    const { Align, DesertAnt } = await import("@desert-ant-labs/align/native");
    configure(DesertAnt);
    const model = await Align.load();
    return {
      async refine({ file, words, language }: { file: string; words: { text: string; start: number; end: number }[]; language: string }) {
        if (!Align.isSupported(language) || words.length === 0) return words.map((w) => ({ ...w, refined: false }));
        const audio = await decodeAudio(file, 16000);
        const refined = await model.refine(audio.samples, audio.sampleRate, words, { language });
        return refined.map((w) => ({ text: w.text, start: w.start, end: w.end, refined: w.refined }));
      },
    };
  },
};

export const who: ModelModule = {
  async load() {
    const { Who, DesertAnt } = await import("@desert-ant-labs/who/native");
    configure(DesertAnt);
    const model = await Who.load();
    return {
      async diarize({ file, minSpeakerShare }: { file: string; minSpeakerShare: number }) {
        const audio = await decodeAudio(file, 16000);
        const result = (await model.diarize({ samples: audio.samples, sampleRate: audio.sampleRate })).keepingSpeakers({
          minimumShare: minSpeakerShare,
        });
        return {
          turns: result.turns.map((t) => ({ speaker: t.speaker, start: t.start, end: t.end })),
          duration: result.duration,
          speakerCount: result.speakerCount,
        };
      },
    };
  },
};

export const uhm: ModelModule = {
  async load() {
    const { Uhm, DesertAnt } = await import("@desert-ant-labs/uhm/native");
    configure(DesertAnt);
    const model = await Uhm.load();
    return {
      async detect({ file, bias }: { file: string; bias: "recall" | "balanced" | "precision" }) {
        const audio = await decodeAudio(file, 16000);
        const result = await model.detect(audio.samples, audio.sampleRate, { bias, includeTypes: false });
        return {
          fillers: result.fillers.map((f) => ({ start: f.start, end: f.end, confidence: f.confidence })),
          duration: result.audioDuration,
        };
      },
    };
  },
};

/** Loudness names the tool takes → Clear's presets (integrated LUFS). */
const LOUDNESS = { podcast: "podcast", streaming: "spotify", broadcast: "broadcast", off: null } as const;

export const clear: ModelModule = {
  async load() {
    const { Clear, DesertAnt, LOUDNESS_PRESETS } = await import("@desert-ant-labs/clear/native");
    configure(DesertAnt);
    const model = await Clear.load();
    return {
      async enhance(
        { file, out, strength, loudness }: { file: string; out: string; strength: number; loudness: keyof typeof LOUDNESS },
        progress,
      ) {
        progress(0, 1, "Decoding the recording");
        const audio = await decodeAudio(file, 48000);
        progress(0.1, 1, "Cleaning the recording");
        const target = LOUDNESS[loudness];
        const result = await model.enhance(audio.samples, audio.sampleRate, { strength, targetLUFS: target });
        writeBytes(out, wav16(result.samples, result.sampleRate));
        progress(1, 1, "Saved the cleaned recording");
        return {
          duration: result.durationSec,
          sampleRate: result.sampleRate,
          inputLufs: result.measuredLUFS,
          targetLufs: target === null ? null : LOUDNESS_PRESETS[target],
          truePeakDbfs: result.measuredTruePeakDBFS,
        };
      },
    };
  },
};
