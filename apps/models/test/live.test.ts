/** Every tool against the real Desert Ant models. Downloads weights on first run (about 1.3 GB in
 * total, Voz alone 640 MB) into the platform cache, so it only runs with VULCANUS_LIVE_MODELS=1:
 *
 *   VULCANUS_LIVE_MODELS=1 bun test test/live.test.ts
 */
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { platformSupported } from "../src/config.ts";
import { pool, TOOLS } from "../src/tools.ts";

const live = process.env.VULCANUS_LIVE_MODELS === "1" && platformSupported();
const FIXTURES = path.join(import.meta.dir, "fixtures");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "models-live-"));
for (const name of ["speech.flac", "speech.wav", "beach.png"]) fs.copyFileSync(path.join(FIXTURES, name), path.join(work, name));
const file = (name: string) => path.join(work, name);
const ctx = { progress() {}, signal: new AbortController().signal };
const call = (name: string, args: Record<string, unknown>) => {
  const tool = TOOLS.find((t) => t.name === name)!;
  return tool.run(tool.args.parse(args), ctx) as Promise<any>;
};
afterAll(() => pool.stopAll());

describe.if(live)("live models", () => {
  test("text", async () => {
    expect((await call("suggest_emoji", { text: "Pay my bills" })).suggestions.length).toBeGreaterThan(0);
    expect((await call("classify_topics", { text: "New GPU doubles transformer inference throughput" })).topics[0].slug).toBe("technology");
    expect((await call("detect_toxic_content", { text: "I will hurt you, you worthless idiot" })).flagged).toBe(true);
    const redacted = await call("redact_personal_data", { text: "Email Anna at anna@example.com.", out: file("r") });
    expect(redacted.redacted_text).toContain("[EMAIL_1]");
    expect(fs.statSync(redacted.mapping_file).mode & 0o777).toBe(0o600);
    // Short posts are ambiguous to Gist ("GPU benchmark" vs "Pasta recipes" nearly tie), so use clear ones.
    const channel = await call("summarize_channel_topics", {
      posts: [
        "The new GPU benchmark shows transformer inference throughput doubled",
        "Rust release notes: faster compile times and a new borrow checker",
        "Kubernetes autoscaling tips for production clusters",
        "Our favourite fresh pasta recipe with tomato sauce",
      ],
    });
    expect(channel.topics[0].slug).toBe("technology");
    expect(channel.topics.map((t: { slug: string }) => t.slug)).toContain("food-drink");
  }, 600_000);

  test("audio", async () => {
    expect((await call("detect_language", { audio_file: file("speech.flac") })).language).toBe("en");
    const transcript = await call("transcribe_audio", { audio_file: file("speech.flac") });
    expect(fs.readFileSync(transcript.text_file, "utf8")).toContain("daughter");
    const times = await call("get_word_timestamps", { audio_file: file("speech.wav") });
    expect(times.language).toBe("en");
    expect(times.refined_count).toBeGreaterThan(times.word_count / 2);
    expect((await call("identify_speakers", { audio_file: file("speech.wav") })).duration).toBeCloseTo(11.07, 1);
    expect((await call("find_filler_sounds", { audio_file: file("speech.wav") })).count).toBe(0);
    const enhanced = await call("enhance_speech", { audio_file: file("speech.flac") });
    expect(enhanced.target_loudness_lufs).toBe(-19);
    expect(fs.existsSync(enhanced.enhanced_file)).toBe(true);
  }, 1_200_000);

  test("image", async () => {
    const analysis = await call("analyze_photo", { image_file: file("beach.png") });
    expect(analysis.kind).toBe("photo");
    expect(analysis.face_count).toBeGreaterThan(0);
    const crop = await call("suggest_photo_crop", { image_file: file("beach.png"), aspect: 1, output_file: file("sq.jpg") });
    expect(crop.pixels.x1 - crop.pixels.x0).toBeCloseTo(crop.pixels.y1 - crop.pixels.y0, -1);
    expect(fs.existsSync(file("sq.jpg"))).toBe(true);
    expect((await call("check_image_safety", { image_file: file("beach.png") })).nsfw).toBe(false);
    fs.copyFileSync(file("beach.png"), file("beach2.png"));
    const dupes = await call("find_duplicate_photos", { image_files: [file("beach.png"), file("beach2.png")] });
    expect(dupes.groups).toHaveLength(1);
  }, 600_000);
});
