/** --color: HDR to SDR, LUT application, color-tag fixes and color correction over one encode.
 *
 *   ffmpef iphone_hdr.mov --color --to-sdr                          PQ/HLG -> BT.709 SDR, Hable tonemap
 *   ffmpef iphone_hdr.mov --color --to-sdr --tonemap mobius --peak 1000
 *   ffmpef slog3.mp4 --color --lut SLog3_to_Rec709.cube            any Log -> 709, or a look
 *   ffmpef clip.mp4 --color --lut look.cube --lut-strength 0.6
 *   ffmpef wrongly_tagged.mp4 --color --retag bt709                metadata only, stream copy
 *   ffmpef iphone_dv.mov --color --strip-dovi                      drop Dolby Vision RPU, keep the HLG base layer
 *   ffmpef flat.mp4 --color --correct --exposure 0.3 --contrast 1.1 --saturation 1.05 --temperature 5600 --tint -0.05
 *   ffmpef flat.mp4 --color --correct --gamma 1.2 --lift 0.04 --gain -0.03
 *   ffmpef flat.mp4 --color --correct --levels-in-black 16 --levels-in-white 235 --curves medium_contrast
 *   ffmpef logo_4444.mov --color --correct --exposure 0.3 --keep-alpha -o logo_graded.mov
 *   ffmpef graded.mp4 --color --correct --legalize ebu-r103        clamp only
 *   ffmpef log.mov --color --lut to709.cube --legalize bt709       the LUT, then the clamp, one encode
 *
 * The chain runs LUTs, then --to-sdr, then the corrections, then --legalize. --retag/--strip-dovi
 * are metadata-only (stream copy) and cannot be combined with pixel operations.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { CliError, ffmpegBinary, filterPath, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

/** Tonemap algorithms of ffmpeg's tonemap filter. */
const TONEMAPS = ["hable", "mobius", "reinhard", "linear", "gamma", "clip"] as const;

/** Correction curves (--curves), as curves-filter point lists. */
const CURVE_PRESETS: Record<string, string> = {
  medium_contrast: "0/0 0.25/0.21 0.5/0.5 0.75/0.79 1/1",
  strong_contrast: "0/0 0.25/0.15 0.5/0.5 0.75/0.85 1/1",
  flat: "0/0 0.25/0.28 0.5/0.5 0.75/0.72 1/1",
};

/** Tag values valid for primaries, transfer and matrix at once. */
const RETAGS = ["bt709", "smpte170m"] as const;

/** Correction flags that require --correct. */
const CORRECTION_FLAGS = ["exposure", "contrast", "saturation", "temperature", "tint", "gamma", "lift", "gain", "levels-in-black", "levels-in-white", "curves"] as const;

/** The YUV pixel format to encode a filtered frame in: the source's own (full-range "yuvj" as
 *  its limited-range twin), or 4:2:0 for RGB and anything x264 does not take. */
export function yuvFormatFor(pixFmt: string | undefined): string {
  const match = /^yuvj?(4(?:20|22|44)p(?:10le)?)$/.exec(pixFmt ?? "");
  return match ? `yuv${match[1]}` : "yuv420p";
}

/** Streams of a file that are not Dolby Vision RPU/metadata (for --strip-dovi). */
async function nonDoviStreams(file: string): Promise<number[]> {
  const proc = Bun.spawnSync([ffmpegBinary(), "-hide_banner", "-i", file]);
  const text = proc.stderr.toString();
  const streams: number[] = [];
  for (const line of text.split("\n")) {
    const match = /Stream #\d+:(\d+)/.exec(line);
    if (match === null) continue;
    if (/dovi|dvh1|dvhe|dvv/i.test(line)) continue; // the RPU or DV metadata stream
    streams.push(Number(match[1]));
  }
  return streams;
}

/** Bit depth of a pixel format (8, 10, 12 or 16). */
function bitDepth(pixFmt: string | undefined): number {
  const match = pixFmt === undefined ? null : /(\d{2})(?:le|be)$/.exec(pixFmt) ?? /^p(010|016)$/.exec(pixFmt);
  return match === null ? 8 : Number(match[1]);
}

export const color: Script = {
  name: "color",
  description: "HDR to SDR, apply .cube LUTs, fix color tags, or correct exposure/contrast/temperature and legalize the range.",
  usage:
    "--to-sdr [--tonemap hable|mobius|reinhard|linear|gamma|clip] [--peak <n>] | --lut FILE.cube [--lut-strength 0-1] (repeatable); " +
    "--retag bt709|smpte170m and --strip-dovi are metadata-only (stream copy); " +
    "--correct [--exposure <-3..3>] [--contrast] [--saturation] [--temperature <K>] [--tint <-1..1>] [--gamma] [--lift <-1..1>] " +
    "[--gain <-1..1>] " +
    "[--levels-in-black N --levels-in-white N] [--curves medium_contrast|strong_contrast|flat]; " +
    "--legalize ebu-r103|bt709 clamps to the legal range; --keep-alpha encodes ProRes 4444 (needs a .mov/.mkv output)",
  async run(input: string, options: Options): Promise<string> {
    const toSdr = options.has("to-sdr");
    const lutFiles = options.all("lut");
    const retag = options.optional("retag");
    const stripDovi = options.has("strip-dovi");
    const correct = options.has("correct");
    const keepAlpha = options.has("keep-alpha");
    const output = outputPath(input, "color", options);

    // Metadata-only mode: stream copy, no pixel operations.
    if (retag !== undefined || stripDovi) {
      if (toSdr || lutFiles.length > 0 || correct || keepAlpha) {
        throw new CliError("--retag/--strip-dovi only change metadata (stream copy); they cannot be combined with pixel operations");
      }
      if (retag !== undefined && !(RETAGS as readonly string[]).includes(retag)) {
        throw new CliError(`--retag must be one of ${RETAGS.join(", ")}, got ${JSON.stringify(retag)}`);
      }
      const args = ["-i", input];
      if (stripDovi) {
        for (const stream of await nonDoviStreams(input)) args.push("-map", `0:${stream}`);
      } else {
        args.push("-map", "0");
      }
      args.push("-c", "copy");
      if (retag !== undefined) args.push("-color_primaries", retag, "-color_trc", retag, "-colorspace", retag);
      await runFfmpeg([...args, output]);
      return output;
    }

    if (!toSdr && lutFiles.length === 0 && !correct && !options.has("legalize")) {
      throw new CliError("pass --to-sdr, --lut, --correct or --legalize (or --retag/--strip-dovi for metadata-only fixes)");
    }
    if (toSdr && lutFiles.length > 0) throw new CliError("--to-sdr and --lut are mutually exclusive");
    for (const lut of lutFiles) {
      if (!fs.existsSync(lut)) throw new CliError(`LUT file not found: ${lut}`);
    }
    if (!correct) {
      for (const flag of CORRECTION_FLAGS) {
        if (options.has(flag)) throw new CliError(`--${flag} needs --correct`);
      }
    }
    if (options.has("lut-strength") && lutFiles.length === 0) throw new CliError("--lut-strength needs --lut");
    const strength = options.range("lut-strength", options.number("lut-strength", 1), 0, 1);
    if (options.has("tonemap") && !toSdr) throw new CliError("--tonemap needs --to-sdr");
    const tonemapName = options.pick("tonemap", TONEMAPS, "hable");
    if (options.has("peak") && !toSdr) throw new CliError("--peak needs --to-sdr");
    const peak = options.has("peak") ? options.range("peak", options.number("peak", 0), 0, 10000) : undefined;
    if (toSdr && keepAlpha) throw new CliError("--keep-alpha and --to-sdr are mutually exclusive (tonemapping flattens the alpha away)");

    const info = await probe(input);
    if (!info.hasVideo) throw new CliError(`input has no video: ${input}`);

    // Correction values (only flags that are present become filters).
    const exposure = options.has("exposure") ? options.range("exposure", options.number("exposure", 0), -3, 3) : undefined;
    const contrast = options.has("contrast") ? options.range("contrast", options.number("contrast", 1), 0, 2) : undefined;
    const saturation = options.has("saturation") ? options.range("saturation", options.number("saturation", 1), 0, 3) : undefined;
    const temperature = options.has("temperature") ? options.range("temperature", options.number("temperature", 6500), 1000, 40000) : undefined;
    const tint = options.has("tint") ? options.range("tint", options.number("tint", 0), -1, 1) : undefined;
    const gamma = options.has("gamma") ? options.range("gamma", options.number("gamma", 1), 0.1, 10) : undefined;
    const lift = options.has("lift") ? options.range("lift", options.number("lift", 0), -1, 1) : undefined;
    // Gain is a signed delta around neutral (0 = no change), like --lift.
    const gain = options.has("gain") ? options.range("gain", options.number("gain", 0), -1, 1) : undefined;
    const levelsBlack = options.has("levels-in-black") ? options.number("levels-in-black", 0) : undefined;
    const levelsWhite = options.has("levels-in-white") ? options.number("levels-in-white", 255) : undefined;
    if ((levelsBlack === undefined) !== (levelsWhite === undefined)) {
      throw new CliError("--levels-in-black and --levels-in-white go together");
    }
    if (levelsBlack !== undefined && (levelsBlack < 0 || levelsBlack > 255 || levelsWhite! < levelsBlack)) {
      throw new CliError(`--levels-in-black/--levels-in-white must be 0-255 with the white above the black, got ${levelsBlack}/${levelsWhite}`);
    }
    const curvesName = options.optional("curves");
    if (curvesName !== undefined && !(curvesName in CURVE_PRESETS)) {
      throw new CliError(`--curves must be one of ${Object.keys(CURVE_PRESETS).join(", ")}, got ${JSON.stringify(curvesName)}`);
    }
    const legalize = options.optional("legalize");
    if (legalize !== undefined && !["ebu-r103", "bt709"].includes(legalize)) {
      throw new CliError(`--legalize must be ebu-r103 or bt709, got ${JSON.stringify(legalize)}`);
    }

    // Build the filter chain: LUTs, then to-sdr, then corrections, then legalize.
    const filters: string[] = [];
    let counter = 0;
    const label = (): string => `[f${counter++}]`;
    let current = "[0:v]";
    const emit = (filter: string): void => {
      const out = label();
      filters.push(`${current}${filter}${out}`);
      current = out;
    };

    for (const lut of lutFiles) {
      const file = filterPath(lut);
      if (strength >= 1) {
        emit(`lut3d=file=${file}`);
      } else {
        // Blend the LUTed frame back over the original by --lut-strength.
        const base = label();
        const luted = label();
        const lutOut = label();
        const mixed = label();
        filters.push(`${current}split=2${base}${luted}`);
        filters.push(`${luted}lut3d=file=${file}${lutOut}`);
        filters.push(`${base}${lutOut}blend=all_expr='A*${(1 - strength).toFixed(3)}+B*${strength.toFixed(3)}'${mixed}`);
        current = mixed;
      }
    }

    if (toSdr) {
      // Linearize (PQ or HLG), tonemap, then convert primaries/matrix to BT.709.
      const peakArg = peak === undefined ? "" : `:peak=${peak}`;
      emit(`zscale=transfer=linear:npl=1000,format=gbrpf32le,zscale=primaries=bt709:transfer=bt709:matrix=bt709:range=pc,tonemap=tonemap=${tonemapName}${peakArg},format=yuv420p`);
    }

    if (correct) {
      if (exposure !== undefined) emit(`exposure=exposure=${exposure}`);
      if (temperature !== undefined) emit(`colortemperature=temperature=${temperature}`);
      // Tint: positive toward magenta (less green), negative toward green.
      if (tint !== undefined) emit(`colorbalance=gm=${(-tint).toFixed(3)}`);
      if (contrast !== undefined || saturation !== undefined || gamma !== undefined) {
        emit(`eq=contrast=${contrast ?? 1}:saturation=${saturation ?? 1}:gamma=${gamma ?? 1}`);
      }
      // Approximate three-way: lift raises the shadows, gain (a signed delta) scales the highlights.
      if (lift !== undefined || gain !== undefined) {
        const g = (1 + (gain ?? 0)).toFixed(3);
        const l = (lift ?? 0).toFixed(3);
        const expr = (channel: string): string => `${channel}='clip(val*${g}+${l}*(1-val),0,1)'`;
        emit(`lutrgb=${expr("r")}:${expr("g")}:${expr("b")}`);
      }
      if (levelsBlack !== undefined) {
        const black = (levelsBlack / 255).toFixed(5);
        const white = (levelsWhite! / 255).toFixed(5);
        emit(`colorlevels=rimin=${black}:gimin=${black}:bimin=${black}:rimax=${white}:gimax=${white}:bimax=${white}`);
      }
      if (curvesName !== undefined) emit(`curves=all='${CURVE_PRESETS[curvesName]}'`);
    }

    if (legalize !== undefined) {
      // Clamp to the legal broadcast range (EBU R103: luma 16-235, chroma 16-240 at 8 bit),
      // scaled for 10/12-bit input.
      const scale = 2 ** (bitDepth(info.pixFmt) - 8);
      const lo = 16 * scale;
      const hi = 235 * scale;
      const cuv = 240 * scale;
      emit(`lutyuv=y='clip(val,${lo},${hi})':u='clip(val,${lo},${cuv})':v='clip(val,${lo},${cuv})'`);
    }

    const args = ["-i", input];
    if (filters.length > 0) {
      args.push("-filter_complex", filters.join(";"), "-map", current, "-map", "0:a?");
    } else {
      args.push("-map", "0:v:0", "-map", "0:a?");
    }
    if (keepAlpha) {
      const ext = path.extname(output).toLowerCase();
      if (ext !== ".mov" && ext !== ".mkv") {
        throw new CliError(`--keep-alpha needs a .mov or .mkv output (ProRes 4444), got ${ext === "" ? "(no extension)" : ext}`);
      }
      args.push("-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le");
    } else {
      // RGB filters (lut3d, lutrgb, curves...) would otherwise hand x264 a 4:4:4 frame, which
      // the delivery encoders (H.264 high profile) refuse: keep the source's YUV format.
      args.push("-c:v", "libx264", "-crf", "16", "-pix_fmt", toSdr ? "yuv420p" : yuvFormatFor(info.pixFmt));
    }
    if (toSdr || legalize === "bt709") {
      args.push("-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709");
    }
    await runFfmpeg([...args, output]);
    return output;
  },
};