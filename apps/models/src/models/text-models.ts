/** The text models that need a native core: Emo (emoji), Gist (topics), Toxic (hate-speech triage),
 * Redact (personal data). Tongue is plain arithmetic and runs in the server process instead.
 */
import { configure, type ModelModule } from "./types.ts";

const SKIN_TONES = {
  light: "light",
  medium_light: "mediumLight",
  medium: "medium",
  medium_dark: "mediumDark",
  dark: "dark",
} as const;

export const emo: ModelModule = {
  async load() {
    const { Emo, DesertAnt } = await import("@desert-ant-labs/emo/native");
    configure(DesertAnt);
    const model = await Emo.load();
    return {
      async suggest({ text, limit, skinTone }: { text: string; limit: number; skinTone: keyof typeof SKIN_TONES | null }) {
        if (!text.trim()) return [];
        return await model.suggestions(text, { limit, skinTone: skinTone ? SKIN_TONES[skinTone] : "default" });
      },
    };
  },
};

export const gist: ModelModule = {
  async load() {
    const { Gist, DesertAnt, channelTopics } = await import("@desert-ant-labs/gist/native");
    configure(DesertAnt);
    const model = await Gist.load();
    return {
      async classify({ text, topK, threshold }: { text: string; topK: number; threshold: number | null }) {
        return await model.classify(text, { topK, ...(threshold !== null ? { threshold } : {}) });
      },
      async channel({
        posts,
        timestampsMillis,
        topN,
        minPosts,
        halfLifeDays,
      }: { posts: string[]; timestampsMillis: number[] | null; topN: number; minPosts: number; halfLifeDays: number | null }) {
        const names: Record<string, string> = {};
        const scored = [];
        for (const [i, text] of posts.entries()) {
          // Every topic with its name: classify with no threshold returns the whole distribution.
          const topics = await model.classify(text, { topK: 36, threshold: 0 });
          for (const topic of topics) names[topic.slug] = topic.name;
          scored.push({
            topics: Object.fromEntries(topics.map((t) => [t.slug, t.score])),
            ...(timestampsMillis ? { timestampMillis: timestampsMillis[i] } : {}),
          });
        }
        const topics = channelTopics(scored, {
          topN,
          minPosts,
          halfLifeDays: halfLifeDays ?? 0,
          nowMillis: Date.now(),
        });
        return topics.map((t) => ({ slug: t.slug, name: names[t.slug] ?? t.slug, share: t.share, post_count: t.postCount }));
      },
    };
  },
};

/** Toxic's content heads. The package's `/native` entry does not export CONTENT_LABELS (6.0.1), so they live here. */
const CONTENT_LABELS = ["HATEFUL", "ABUSIVE", "THREAT"] as const;

export const toxic: ModelModule = {
  async load() {
    const { Toxic, DesertAnt } = await import("@desert-ant-labs/toxic/native");
    configure(DesertAnt);
    const model = await Toxic.load();
    return {
      async analyze({ text }: { text: string }) {
        const result = await model.analyze(text);
        const head = (label: keyof typeof result.scores) => ({
          label,
          score: result.scores[label],
          flagged: result.flagged.includes(label),
        });
        return {
          flagged: result.isToxic,
          content: CONTENT_LABELS.map(head),
          targets: result.targets.map(head),
        };
      },
    };
  },
};

export const redact: ModelModule = {
  async load() {
    const { Redact, DesertAnt } = await import("@desert-ant-labs/redact/native");
    configure(DesertAnt);
    const model = await Redact.load();
    return {
      async redact({ text, minConfidence, labels }: { text: string; minConfidence: number; labels: string[] | null }) {
        const result = await model.redaction(text, { minimumConfidence: minConfidence, ...(labels ? { labels } : {}) });
        return {
          redactedText: result.redactedText,
          items: result.items.map((i) => ({
            label: i.label,
            original: i.original,
            placeholder: i.placeholder,
            confidence: i.confidence,
            start: i.start,
            end: i.end,
          })),
        };
      },
    };
  },
};
