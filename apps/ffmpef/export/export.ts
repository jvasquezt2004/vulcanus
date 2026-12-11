/** --export: export a clip into a delivery or master preset.
 *
 *   ffmpef final.mp4 --export --preset youtube
 *   ffmpef final.mp4 --export --preset reels --fit crop
 *   ffmpef final.mp4 --export --preset reels --no-normalize   # report the loudness, deliver as is
 *   ffmpef final.mp4 --export --preset prores -o master.mov
 *   ffmpef final.mp4 --export --preset dnxhr-hq -o master.mov
 *   ffmpef final.mp4 --export --preset copy -o delivered.mp4
 *   ffmpef --export --list                                    # every preset and what it is
 *
 * Delivery presets (youtube*, reels, tiktok, shorts, linkedin, facebook, x, h265) reshape the
 * source to the preset frame with --fit fit|crop|stretch (default fit: letterbox/pillarbox,
 * never stretched) and loudness-normalise the audio to -14 LUFS (EBU R128, two-pass loudnorm);
 * --no-normalize measures and reports the loudness on stderr and delivers the sound as it is.
 * Masters (prores, dnxhr*, alpha masters, key-fill) keep the source size and rate; --copy
 * re-encodes nothing. Alpha masters refuse a source without alpha and read the alpha back
 * after encoding; --alpha-mode straight|premultiplied converts the matte.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { channelCount, CliError, ffmpegBinary, originalPath, probe, runFfmpeg, runFfmpegCapture, type Options, type Script } from "../src/shared";
import { PRESETS, PRESET_NAMES, type Preset } from "./presets";
import { normalizeFilter } from "../loudness/normalize";

/** The loudness target for delivery presets (platform normalisation loudspecks). */
const LOUDNESS_TARGET = { i: -14, tp: -1.5, lra: 11 };

/** Pixel formats that carry an alpha channel. */
function hasAlpha(pixFmt: string | undefined): boolean {
  return pixFmt !== undefined && /(?:yuva|^ya\d|argb|abgr|rgba|bgra|gbrap|ayuv|yxia)/.test(pixFmt);
}

/** Whether a source carries alpha; webm VP9 needs the libvpx-vp9 decoder to show it. */
async function sourceHasAlpha(file: string, pixFmt: string | undefined): Promise<boolean> {
  if (hasAlpha(pixFmt)) return true;
  if (!file.toLowerCase().endsWith(".webm")) return false;
  const proc = Bun.spawnSync([ffmpegBinary(), "-hide_banner", "-c:v", "libvpx-vp9", "-i", file]);
  const video = /Stream #\d+:\d+[^\n]*: Video: ([^\n]*)/.exec(proc.stderr.toString())?.[1] ?? "";
  return /yuva/.test(video);
}

let encoders: Set<string> | undefined;

/** Whether the bundled ffmpeg has an encoder (cached; `ffmpeg -encoders` once per process). */
function hasEncoder(name: string): boolean {
  if (encoders === undefined) {
    const proc = Bun.spawnSync([ffmpegBinary(), "-hide_banner", "-encoders"]);
    encoders = new Set(
      proc.stdout.toString().split("\n").map((line) => /^\s*\S+\s+([a-z0-9_]+)\s/.exec(line)?.[1]).filter((n): n is string => n !== undefined),
    );
  }
  return encoders.has(name);
}

/** The AV1 encoder arguments: libsvtav1, libaom-av1 as fallback, missing_tool without either. */
function av1Encoder(): string[] {
  if (hasEncoder("libsvtav1")) return ["libsvtav1", "-crf", "30"];
  if (hasEncoder("libaom-av1")) return ["libaom-av1", "-crf", "30", "-b:v", "0"];
  throw new Error("missing_tool: the bundled ffmpeg has no AV1 encoder (libsvtav1 or libaom-av1)");
}

/** The HDR10/HLG colour-tag arguments of a file, or null when it is SDR. */
async function hdrTagsFor(file: string): Promise<string[] | null> {
  const proc = Bun.spawnSync([ffmpegBinary(), "-hide_banner", "-i", file]);
  const text = proc.stderr.toString();
  const video = /Stream #\d+:\d+[^\n]*: Video: ([^\n]*)/.exec(text)?.[1] ?? "";
  if (/smpte2084/i.test(video)) {
    return ["-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020_ncl", "-color_range", "tv"];
  }
  if (/arib-std-b67/i.test(video)) {
    return ["-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020_ncl", "-color_range", "tv"];
  }
  if (/bt2020/i.test(video)) {
    return ["-color_primaries", "bt2020", "-color_trc", "bt2020", "-colorspace", "bt2020_ncl", "-color_range", "tv"];
  }
  return null;
}

/** The frame rate of a file (from `ffmpeg -i`), when reported. */
async function frameRate(file: string): Promise<number | undefined> {
  const proc = Bun.spawnSync([ffmpegBinary(), "-hide_banner", "-i", file]);
  const match = /(\d+(?:\.\d+)?)\s+fps/.exec(proc.stderr.toString());
  return match ? Number(match[1]) : undefined;
}

/** Loudness measurements of the audio (loudnorm's print_format=json block). */
interface Loudness {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
}

async function measureLoudness(input: string): Promise<Loudness | undefined> {
  try {
    const stderr = await runFfmpegCapture([
      "-i", input, "-map", "0:a",
      "-af", `loudnorm=I=${LOUDNESS_TARGET.i}:TP=${LOUDNESS_TARGET.tp}:LRA=${LOUDNESS_TARGET.lra}:print_format=json`,
      "-f", "null", "-",
    ]);
    const json = /\{[\s\S]*?\}/.exec(stderr)?.[0];
    if (json === undefined) return undefined;
    const parsed = JSON.parse(json) as Partial<Loudness>;
    return parsed.input_i === undefined ? undefined : (parsed as Loudness);
  } catch {
    return undefined; // no audio or no loudnorm: nothing to report
  }
}

/** The sample rate the preset delivers (its -ar), else the source's. */
function outputRate(preset: Preset, sourceRate: number | undefined): number {
  const at = preset.audio?.indexOf("-ar") ?? -1;
  const rate = at >= 0 ? Number(preset.audio![at + 1]) : Number.NaN;
  return Number.isFinite(rate) ? rate : (sourceRate ?? 48000);
}

/** The loudness filter: an exact gain with a true-peak guard after a measurement, otherwise
 *  (no measurement, or as a fallback) loudnorm's own dynamic mode. */
function loudnessFilter(measured: Loudness | undefined, sampleRate: number): string {
  const exact = measured === undefined ? undefined : normalizeFilter(measured, LOUDNESS_TARGET.i, LOUDNESS_TARGET.tp, sampleRate);
  return exact ?? `loudnorm=I=${LOUDNESS_TARGET.i}:TP=${LOUDNESS_TARGET.tp}:LRA=${LOUDNESS_TARGET.lra}`;
}

/** The preset's audio encoder arguments with the bitrate scaled for more than two channels (a
 *  stereo rate spread over 5.1 starves the codec, and its overshoot breaks the true-peak target). */
function audioArgs(audio: string[], channels: number | undefined): string[] {
  const at = audio.indexOf("-b:a");
  if (at < 0 || channels === undefined || channels <= 2) return audio;
  const kbps = Number(/^(\d+)k$/.exec(audio[at + 1] ?? "")?.[1]);
  if (!Number.isFinite(kbps)) return audio;
  const scaled = Math.min(640, Math.round((kbps * channels) / 2 / 32) * 32);
  return audio.map((value, index) => (index === at + 1 ? `${scaled}k` : value));
}

/** Fail when a file lost its alpha (every alpha byte opaque). VP9 files need the libvpx-vp9
 *  decoder: the native vp9 decoder silently drops the WebM alpha side data. */
async function verifyAlpha(file: string, decoder?: string): Promise<void> {
  const args = [ffmpegBinary(), "-y"];
  if (decoder !== undefined) args.push("-c:v", decoder);
  args.push("-i", file, "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1");
  const out = Bun.spawnSync(args);
  if (out.exitCode !== 0) {
    throw new Error(`cannot read the alpha back from ${file}: ${out.stderr.toString().trim().split("\n").slice(-2).join(" ")}`);
  }
  const buf = out.stdout;
  let minAlpha = 255;
  for (let i = 3; i < buf.length; i += 4) if (buf[i]! < minAlpha) minAlpha = buf[i]!;
  if (minAlpha >= 250) throw new Error(`${file} lost its alpha channel (every alpha value is 255)`);
}


/** The output path: -o when given, otherwise <stem>_export_<preset><ext> (png-sequence: a folder). */
function exportOutput(input: string, presetName: string, preset: Preset, options: Options): string {
  const override = options.optional("out") ?? options.optional("o");
  if (override !== undefined) return override;
  const parsed = path.parse(originalPath(input));
  const ext = preset.ext || parsed.ext;
  return path.join(parsed.dir, `${parsed.name}_export_${presetName}${ext}`);
}

/** The --export --list report. */
function listText(): string {
  const lines = [
    "Usage: ffmpef <file> --export --preset NAME [options]",
    "       ffmpef --export --list",
    "",
    "Presets:",
  ];
  for (const name of PRESET_NAMES) {
    lines.push(`  ${name.padEnd(16)}${PRESETS[name]!.summary}`);
  }
  lines.push(
    "",
    "Options: --fit fit|crop|stretch (default fit; for presets with target dimensions: letterbox,",
    "         centre-crop or stretch); --no-normalize reports the loudness and delivers the sound",
    "         as it is; --alpha-mode straight|premultiplied converts the matte of alpha masters;",
    "         -o PATH writes there instead of <name>_export_<preset><ext>.",
    `Loudness: delivery presets normalise to ${LOUDNESS_TARGET.i} LUFS integrated (EBU R128: measured, then an exact gain with a 4x-oversampled limiter holding the true peak under ${LOUDNESS_TARGET.tp} dBTP).`,
    "Masters (prores, dnxhr*, alpha masters, key-fill) keep the source size and rate;",
    "--preset copy re-encodes nothing.",
  );
  return lines.join("\n");
}

export const exportMedia: Script = {
  name: "export",
  description: "Export a clip into a delivery or master preset (youtube/reels/tiktok/prores/DNxHR/alpha masters/copy...); see --export --list.",
  input: "optional",
  usage: "--preset NAME (see `ffmpef --export --list` for every preset); --fit fit|crop|stretch; --no-normalize; --alpha-mode straight|premultiplied",
  async run(input: string, options: Options): Promise<string> {
    if (options.has("list")) return listText();
    if (input === "") throw new CliError("--export needs an input file, or --list to see the presets");

    const info = await probe(input);
    if (!info.hasVideo) throw new CliError(`input has no video: ${input}`);

    const presetName = options.string("preset");
    const preset = PRESETS[presetName];
    if (preset === undefined) {
      throw new CliError(`unknown preset ${JSON.stringify(presetName)}; run \`ffmpef --export --list\` to see them`);
    }
    const fit = options.pick("fit", ["fit", "crop", "stretch"] as const, "fit");
    if (options.has("fit") && preset.target === undefined) {
      throw new CliError(`--fit needs a preset with target dimensions (${presetName} keeps the source size)`);
    }
    const alphaMode = options.optional("alpha-mode");
    if (alphaMode !== undefined && alphaMode !== "straight" && alphaMode !== "premultiplied") {
      throw new CliError(`--alpha-mode must be straight or premultiplied, got ${JSON.stringify(alphaMode)}`);
    }
    if (alphaMode !== undefined && !(preset.requireAlpha || preset.keyFill)) {
      throw new CliError(`--alpha-mode applies to alpha masters and key-fill, not ${presetName}`);
    }
    if (preset.maxDuration !== undefined && info.duration !== undefined && info.duration > preset.maxDuration + 0.01) {
      throw new CliError(
        `${presetName} allows at most ${preset.maxDuration} s, the input is ${info.duration.toFixed(1)} s — cut it first (\`ffmpef ${input} --cut --start ... --end ...\`)`,
      );
    }
    if (preset.requireAlpha && !(await sourceHasAlpha(input, info.pixFmt))) {
      throw new CliError(`${presetName} keeps the source alpha, but ${input} has none (pixel format ${info.pixFmt ?? "unknown"})`);
    }

    // Stream copy: nothing to change, deliver as it is.
    if (preset.copy) {
      const output = exportOutput(input, presetName, preset, options);
      await runFfmpeg(["-i", input, "-map", "0", "-c", "copy", output]);
      return output;
    }

    // GIF: fixed 480 px / 12 fps palette chain, no audio.
    if (preset.gif) {
      const output = exportOutput(input, presetName, preset, options);
      const filter =
        "[0:v]fps=12,scale=480:-2:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse[vout]";
      await runFfmpeg(["-i", input, "-filter_complex", filter, "-map", "[vout]", output]);
      return output;
    }

    // PNG sequence: numbered RGBA PNGs + manifest.json into a new folder.
    if (preset.pngSequence) {
      const dir = exportOutput(input, presetName, preset, options);
      if (fs.existsSync(dir)) throw new CliError(`output folder already exists: ${dir}`);
      fs.mkdirSync(dir, { recursive: true });
      await runFfmpeg(["-i", input, "-vf", "format=rgba", "-start_number", "1", path.join(dir, "frame_%04d.png")]);
      const frames = fs.readdirSync(dir).filter((file) => file.endsWith(".png")).length;
      if (frames === 0) throw new Error(`${input} produced no frames`);
      const firstFrame = path.join(dir, "frame_0001.png");
      const frameInfo = await probe(firstFrame);
      const manifest = {
        frames,
        width: frameInfo.width ?? info.width,
        height: frameInfo.height ?? info.height,
        fps: await frameRate(input),
        alpha: true,
        first_frame: "frame_0001.png",
        last_frame: `frame_${String(frames).padStart(4, "0")}.png`,
      };
      fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
      await verifyAlpha(firstFrame);
      return dir;
    }

    // key-fill: the fill (source colour, no alpha) and the key (the matte as luma), both ProRes.
    if (preset.keyFill) {
      const output = exportOutput(input, presetName, preset, options);
      const key = `${output.replace(/\.mov$/i, "")}_key.mov`;
      const master = ["-c:v", ...preset.video!, "-c:a", ...preset.audio!];
      await runFfmpeg([
        "-i", input, "-filter_complex", "[0:v]format=yuv422p10le[fill]",
        "-map", "[fill]", "-map", "0:a?", ...master, output,
      ]);
      await runFfmpeg([
        "-i", input, "-filter_complex", "[0:v]alphaextract,format=yuv422p10le[key]",
        "-map", "[key]", "-map", "0:a?", ...master, key,
      ]);
      return output;
    }

    const output = exportOutput(input, presetName, preset, options);

    // HDR delivery keeps the source's HDR10/HLG tags; SDR sources are refused.
    let hdrTags: string[] = [];
    if (preset.hdr) {
      const tags = await hdrTagsFor(input);
      if (tags === null) throw new CliError(`${presetName} needs an HDR10/HLG source; ${input} is SDR`);
      hdrTags = tags;
    }

    // The video chain: --fit reshaping (delivery presets) and the alpha-mode conversion.
    const graphs: string[] = [];
    let vout = "[vout]";
    if (preset.target !== undefined) {
      const { width, height } = preset.target;
      const scale =
        fit === "crop"
          ? `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height}`
          : fit === "stretch"
            ? `scale=${width}:${height}`
            : `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`;
      graphs.push(`[0:v]${scale},setsar=1[vout]`);
    }
    if (alphaMode !== undefined) {
      // Convert the matte: premultiply multiplies the colour by the alpha, unpremultiply
      // divides it back out; alphamerge restores the alpha plane afterwards (the bundled
      // premultiply/unpremultiply filters are unreliable, blend + alphamerge are not).
      const expr = alphaMode === "premultiplied" ? "A*B/255" : "A*255/max(B\\,1)";
      const pixFmt = preset.video !== undefined ? preset.video[preset.video.indexOf("-pix_fmt") + 1] : undefined;
      const from = preset.target !== undefined ? "[vout]" : "[0:v]";
      graphs.push(
        `${from}split[am][asrc]`,
        "[asrc]alphaextract,split[al1][al2]",
        "[am]format=rgba[am8]",
        `[am8][al1]blend=all_expr='${expr}'[pm]`,
        `[pm][al2]alphamerge${pixFmt !== undefined ? `,format=${pixFmt}` : ""}[vout]`,
      );
    }

    // Loudness: two-pass normalisation, or the --no-normalize report on stderr.
    let audioFilter: string | undefined;
    if (info.hasAudio && preset.normalize) {
      const measured = await measureLoudness(input);
      if (options.has("no-normalize")) {
        const lufs = measured === undefined ? "unknown" : `${measured.input_i} LUFS integrated`;
        const tp = measured === undefined ? "?" : `${measured.input_tp} dBTP`;
        console.error(
          `loudness: ${lufs}, ${tp} peak, ${measured?.input_lra ?? "?"} LU LRA ` +
          `(${presetName} targets ${LOUDNESS_TARGET.i} LUFS; delivering the sound as it is)`,
        );
      } else {
        audioFilter = loudnessFilter(measured, outputRate(preset, info.sampleRate));
      }
    }

    const args = ["-i", input];
    // A webm alpha source decodes with alpha only through the libvpx-vp9 decoder wrapper.
    if (originalPath(input).toLowerCase().endsWith(".webm") && preset.requireAlpha) {
      args.unshift("-c:v", "libvpx-vp9");
    }
    if (graphs.length > 0) args.push("-filter_complex", graphs.join(";"), "-map", vout);
    else args.push("-map", "0:v:0");
    if (info.hasAudio) {
      args.push("-map", "0:a?");
      if (preset.audio !== undefined) args.push("-c:a", ...audioArgs(preset.audio, channelCount(info.layout)));
      if (audioFilter !== undefined) args.push("-af", audioFilter);
    }
    if (preset.video !== undefined) args.push("-c:v", ...(preset.av1 ? av1Encoder() : preset.video));
    if (preset.faststart) args.push("-movflags", "+faststart");
    args.push(...hdrTags);

    try {
      await runFfmpeg([...args, output]);
    } catch (error) {
      // The measured (linear) loudnorm can fail on extreme material: retry with the plain
      // dynamic filter before giving up.
      if (audioFilter !== undefined && !audioFilter.startsWith("loudnorm")) {
        args[args.indexOf("-af") + 1] = loudnessFilter(undefined, outputRate(preset, info.sampleRate));
        await runFfmpeg([...args, output]);
      } else {
        throw error;
      }
    }

    if (preset.requireAlpha) await verifyAlpha(output, presetName === "vp9-alpha" ? "libvpx-vp9" : undefined);
    return output;
  },
};