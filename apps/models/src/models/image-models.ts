/** The image models: Eye (photo understanding, crops, near-duplicates) and Moderator (nudity). */
import { loadPixels, saveCrop, uprightSize } from "../image.ts";
import { writeText } from "../files.ts";
import { configure, type ModelModule } from "./types.ts";

type Part = "photo" | "layout" | "faces" | "sharpness";
type Level = "recommended" | "strict";
const CUTOFF: Record<Level, number> = { recommended: 0.5, strict: 0.9 };

export const eye: ModelModule = {
  async load() {
    const { Eye, DesertAnt } = await import("@desert-ant-labs/eye/native");
    configure(DesertAnt);
    const model = await Eye.load();
    return {
      async analyze({ file, parts, maxFaces, strictness, out }: { file: string; parts: Part[]; maxFaces: number; strictness: Level; out: string }) {
        const analysis = await model.analyze(await loadPixels(file), { parts, maxFaces });
        writeText(out, JSON.stringify(analysis));
        const cutoff = CUTOFF[strictness];
        const flag = (tag: string) => (analysis.confidence(tag) === null ? null : analysis.has(tag, strictness));
        const detection = (d: { label: string; confidence: number; box: unknown }) => ({ label: d.label, confidence: d.confidence, box: d.box });
        return {
          kind: analysis.kind,
          top_tags: analysis.tags(strictness).slice(0, 20),
          scores: analysis.scores,
          rotation: analysis.rotation,
          face_count: analysis.faces === null ? null : analysis.faces.length,
          face_tags:
            analysis.faces === null
              ? null
              : analysis.faces.map((face) =>
                  Object.entries(face.confidences)
                    .filter(([, v]) => v >= cutoff)
                    .sort((a, b) => b[1] - a[1])
                    .map(([k]) => k),
                ),
          people: analysis.people?.map(detection) ?? null,
          pets: analysis.pets?.map(detection) ?? null,
          sensitive: flag("sensitive"),
          blurry: flag("blurry"),
        };
      },
      async crop({ file, aspect, outputFile }: { file: string; aspect: number; outputFile: string | null }) {
        const analysis = await model.analyze(await loadPixels(file), { parts: ["layout"] });
        const box = analysis.bestCrop(aspect);
        if (!box) throw new Error("No crop candidates found for this image");
        const { width, height } = await uprightSize(file);
        const pixels = {
          x0: Math.round(box.x0 * width),
          y0: Math.round(box.y0 * height),
          x1: Math.round(box.x1 * width),
          y1: Math.round(box.y1 * height),
        };
        if (outputFile) await saveCrop(file, pixels, outputFile);
        return { fractions: { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 }, pixels };
      },
      async duplicates({ files, captureTimes }: { files: string[]; captureTimes: number[] | null }, progress) {
        const analyses = [];
        for (const [i, file] of files.entries()) {
          progress(i, files.length, `Analyzed ${i} of ${files.length} photos`);
          analyses.push(await model.analyze(await loadPixels(file), { parts: ["photo", "faces"] }));
        }
        return Eye.duplicates(analyses, captureTimes ? { dates: captureTimes } : undefined);
      },
    };
  },
};

export const moderator: ModelModule = {
  async load() {
    const { Moderator, DesertAnt } = await import("@desert-ant-labs/moderator/native");
    configure(DesertAnt);
    const model = await Moderator.load();
    return {
      async analyze({
        file,
        threshold,
        policy,
        quality,
      }: { file: string; threshold: number; policy: "standard" | "allow_topless"; quality: "fast" | "balanced" | "accurate" }) {
        const result = await model.analyze(await loadPixels(file), {
          threshold,
          policy: policy === "allow_topless" ? "allowTopless" : "standard",
          quality,
        });
        const r = result.regions;
        return {
          score: result.score,
          nsfw: result.isNSFW,
          regions: { nipples: r.nipples, genitals: r.genitals, buttocks: r.buttocks, nude: r.nude, sex_act: r.sexAct },
        };
      },
    };
  },
};
