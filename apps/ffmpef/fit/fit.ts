/** --fit: fit a video to a target duration or frame (aspect, exact size, box, rotation,
 *  flip or an animated zoom).
 *
 *   ffmpef input.mp4 --fit --duration 60 --method trim        keep the first 60 s
 *   ffmpef input.mp4 --fit --duration 30 --method speed       retime the whole clip to exactly 30 s
 *   ffmpef input.mp4 --fit --aspect 9:16 --fit pad --width 1080
 *   ffmpef input.mp4 --fit --aspect 9:16 --fit pad --pad-fill blur     blurred frame behind the bars
 *   ffmpef input.mp4 --fit --aspect 9:16 --fit blur                    blurred + darkened fill in one word
 *   ffmpef input.mp4 --fit --aspect 1:1 --fit crop --duration 15 --method trim
 *   ffmpef input.mp4 --fit --aspect 9:16 --fit crop --crop-x 1         keep the right edge
 *   ffmpef talk.mp4 --fit --aspect 9:16 --fit crop --crop-path reframe.json --height 1920   follow a subject
 *   ffmpef input.mp4 --fit --height 1080                               width follows the source aspect
 *   ffmpef input.mp4 --fit --width 1920 --height 1080                  exact frame, no aspect needed
 *   ffmpef input.mp4 --fit --rect 1080:1080:420:0                      exact box W:H:X:Y, no scaling (X:Y centred)
 *   ffmpef input.mp4 --fit --rotate 90                                 rotate 90 degrees clockwise
 *   ffmpef input.mp4 --fit --flip h                                    mirror horizontally
 *   ffmpef input.mp4 --fit --zoom in --zoom-amount 1.5 --zoom-start 3 --zoom-duration 5   push in
 *   ffmpef photo.jpg --fit --duration 6 --zoom in --zoom-amount 1.2 --aspect 16:9 --width 1920   a still as a clip
 *
 * The --fit flag both selects this script and sets the frame mode (pad|crop|blur|stretch,
 * default pad). Duration fitting: --method trim keeps the first N seconds (a stream copy when
 * nothing else changes), --method speed retimes the whole clip with setpts/atempo (atempo
 * spans 0.5x-100x, so slowing down more than 2x is refused). --crop-path takes JSON keys
 * ([{"t":0,"x":0.5},...], x the normalised horizontal subject centre) and interpolates the
 * crop over time. Blur fills: --fit blur darkens the blurred background, --pad-fill blur
 * keeps it as it is. A still image (jpg, png, webp, tif, bmp) becomes a silent clip of --duration
 * seconds (default 5) at --fps (default 30), written as <name>_fit.mp4 unless -o says otherwise;
 * a still with --zoom is upscaled first so the move is smooth rather than stepping by whole pixels.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { CliError, originalPath, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

const STILL_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp"]);

/** True for a still-image file (by extension). */
export function isStill(file: string): boolean {
  return STILL_EXTS.has(path.extname(originalPath(file)).toLowerCase());
}

/** One --crop-path key: t in seconds, x the normalised (0-1) horizontal centre. */
interface CropKey {
  t: number;
  x: number;
}

/** Round to an even number (>= 2) so the frame works with yuv420p. */
function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

/** A positive whole number from a flag. */
function wholeNumber(options: Options, name: string): number | undefined {
  const raw = options.optional(name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new CliError(`--${name} needs a positive whole number, got ${JSON.stringify(raw)}`);
  }
  return value;
}

/** Parse the --crop-path JSON into time-sorted keys. */
function parseCropKeys(text: string, file: string): CropKey[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CliError(`--crop-path file is not valid JSON: ${file}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new CliError(`--crop-path needs a non-empty JSON array of {"t": seconds, "x": 0-1} keys: ${file}`);
  }
  const keys: CropKey[] = parsed.map((entry, index): CropKey => {
    const key = entry as Partial<CropKey>;
    if (typeof key?.t !== "number" || typeof key?.x !== "number" || key.t < 0 || key.x < 0 || key.x > 1) {
      throw new CliError(`--crop-path key ${index + 1} needs {"t": non-negative seconds, "x": 0-1}, got ${JSON.stringify(entry)}`);
    }
    return { t: key.t, x: key.x };
  });
  keys.sort((a, b) => a.t - b.t);
  for (let i = 1; i < keys.length; i++) {
    if (keys[i]!.t <= keys[i - 1]!.t) throw new CliError(`--crop-path times must increase (keys ${i} and ${i + 1} in ${file})`);
  }
  return keys;
}

export const fit: Script = {
  name: "fit",
  description: "Fit a video to a target duration (--method trim|speed) or frame (--aspect/--width/--height, --rect, --rotate, --flip, --zoom, pad/crop/blur fills).",
  usage:
    "--duration N --method trim|speed | --aspect W:H --fit pad|crop|blur|stretch --width N --height N | " +
    "--rect W:H[:X[:Y]] | --rotate 90|180|270 | --flip h|v|both | --zoom in|out [--zoom-amount N --zoom-start S --zoom-duration D]; " +
    "--fit pad --pad-fill color|blur; --fit crop --crop-x -1..1 | --crop-path keys.json; " +
    "a still image (jpg/png/webp/tif/bmp) becomes a --duration clip (default 5 s) at --fps (default 30), e.g. with --zoom in",
  async run(input: string, options: Options): Promise<string> {
    const info = await probe(input);
    if (!info.hasVideo || info.width === undefined || info.height === undefined) {
      throw new CliError(`input has no video: ${input}`);
    }
    const still = isStill(input);
    let output = outputPath(input, "fit", options);
    const stillFps = still ? options.number("fps", 30) : undefined;
    if (still) {
      if (!(stillFps! > 0 && stillFps! <= 120)) throw new CliError(`--fps must be between 0 and 120, got ${stillFps}`);
      if (options.has("method") && options.optional("method") !== "trim") throw new CliError("a still image has no timing to retime: drop --method");
      if (!options.has("out") && !options.has("o")) output = output.replace(/\.[^./]*$/, ".mp4");
      // The clip is as long as --duration says (default 5 s); a zoom spans all of it by default.
      info.duration = options.has("duration") ? options.number("duration", 5) : 5;
      if (!options.has("duration")) options.flags.set("duration", [String(info.duration)]);
    }

    // --- duration fitting
    const durationRaw = options.optional("duration");
    let duration: number | undefined;
    if (durationRaw !== undefined) {
      duration = Number(durationRaw);
      if (!Number.isFinite(duration) || duration <= 0) {
        throw new CliError(`--duration needs a positive number of seconds, got ${JSON.stringify(durationRaw)}`);
      }
    }
    const method = options.pick("method", ["trim", "speed"] as const, "trim");
    if (method === "speed" && duration === undefined) {
      throw new CliError("--method speed needs --duration");
    }
    let speedFactor: number | undefined; // the setpts multiplier (output duration = input * factor)
    if (method === "speed") {
      if (info.duration === undefined) throw new CliError("--method speed needs a known input duration");
      speedFactor = duration! / info.duration;
      const atempoRate = 1 / speedFactor; // the audio tempo change
      if (atempoRate < 0.5 || atempoRate > 100) {
        throw new CliError(
          `--method speed retimes audio with atempo (0.5x-100x): ${info.duration.toFixed(2)}s -> ${duration!.toFixed(2)}s ` +
          `needs ${atempoRate.toFixed(2)}x, which is out of range`,
        );
      }
    }

    // --- geometry: rotation and flips first (they change the frame the rest works on)
    let curWidth = info.width;
    let curHeight = info.height;
    const geom: string[] = [];
    const rotate = options.optional("rotate");
    if (rotate !== undefined) {
      if (!["90", "180", "270", "-90"].includes(rotate)) {
        throw new CliError(`--rotate must be 90, 180, 270 or -90, got ${JSON.stringify(rotate)}`);
      }
      if (rotate === "90") geom.push("transpose=1");
      else if (rotate === "270") geom.push("transpose=2,vflip");
      else if (rotate === "180") geom.push("hflip,vflip");
      if (rotate === "90" || rotate === "270") {
        const swap = curWidth;
        curWidth = curHeight;
        curHeight = swap;
      }
    }
    const flip = options.optional("flip");
    if (flip !== undefined) {
      if (!["h", "v", "both"].includes(flip)) {
        throw new CliError(`--flip must be h, v or both, got ${JSON.stringify(flip)}`);
      }
      if (flip === "h" || flip === "both") geom.push("hflip");
      if (flip === "v" || flip === "both") geom.push("vflip");
    }

    // --- animated zoom (before the frame logic: it works relative to the current frame)
    const zoomDir = options.optional("zoom");
    if (zoomDir !== undefined && zoomDir !== "in" && zoomDir !== "out") {
      throw new CliError(`--zoom must be in or out, got ${JSON.stringify(zoomDir)}`);
    }
    if (zoomDir !== undefined) {
      const amount = options.number("zoom-amount", 2);
      if (!Number.isFinite(amount) || amount < 1) {
        throw new CliError(`--zoom-amount must be at least 1, got ${JSON.stringify(options.last("zoom-amount"))}`);
      }
      const start = options.number("zoom-start", 0);
      if (!Number.isFinite(start) || start < 0) {
        throw new CliError(`--zoom-start must be a non-negative number of seconds, got ${JSON.stringify(options.last("zoom-start"))}`);
      }
      const zoomDuration = options.has("zoom-duration") ? options.number("zoom-duration", 0) : info.duration;
      if (zoomDuration === undefined || !Number.isFinite(zoomDuration) || zoomDuration <= 0) {
        throw new CliError("--zoom-duration needs a positive number of seconds (the input duration is unknown)");
      }
      // Progress 0 -> 1 over [start, start + zoomDuration]; the crop divisor goes 1 -> amount
      // (in) or amount -> 1 (out), then the cropped frame scales back to the current size.
      const progress = `min(max((t-${start})/${zoomDuration},0),1)`;
      const divisor = zoomDir === "in" ? `(1+${amount - 1}*${progress})` : `(${amount}-(${amount - 1}*${progress}))`;
      geom.push(`crop=w='iw/${divisor}':h='ih/${divisor}':x='(iw-ow)/2':y='(ih-oh)/2',scale=${curWidth}:${curHeight}`);
    }

    // --- exact box (--rect W:H[:X[:Y]]), no scaling
    const rectRaw = options.optional("rect");
    if (rectRaw !== undefined) {
      const parts = rectRaw.split(":");
      const rectW = Number(parts[0]);
      const rectH = Number(parts[1]);
      if (!Number.isInteger(rectW) || !Number.isInteger(rectH) || rectW <= 0 || rectH <= 0) {
        throw new CliError(`--rect needs W:H[:X[:Y]] pixels, got ${JSON.stringify(rectRaw)}`);
      }
      if (rectW > curWidth || rectH > curHeight) {
        throw new CliError(`--rect ${rectW}x${rectH} does not fit the ${curWidth}x${curHeight} frame`);
      }
      const rectX = parts[2] !== undefined && parts[2] !== "" ? Number(parts[2]) : Math.floor((curWidth - rectW) / 2);
      const rectY = parts[3] !== undefined && parts[3] !== "" ? Number(parts[3]) : Math.floor((curHeight - rectH) / 2);
      if (!Number.isInteger(rectX) || !Number.isInteger(rectY) || rectX < 0 || rectY < 0 || rectX + rectW > curWidth || rectY + rectH > curHeight) {
        throw new CliError(`--rect ${JSON.stringify(rectRaw)} is outside the ${curWidth}x${curHeight} frame`);
      }
      geom.push(`crop=${rectW}:${rectH}:${rectX}:${rectY}`);
    }

    // --- target frame (--aspect / --width / --height)
    // The bare --fit that selects this script counts as a flag occurrence too, so read only
    // the string values of --fit (the last one wins).
    const fitValues = options.all("fit");
    const fitModeRaw = fitValues.at(-1);
    if (fitModeRaw !== undefined && !["pad", "crop", "blur", "stretch"].includes(fitModeRaw)) {
      throw new CliError(`--fit must be pad, crop, blur or stretch, got ${JSON.stringify(fitModeRaw)}`);
    }
    const fitMode = fitModeRaw ?? "pad";
    let target: { width: number; height: number } | undefined;
    if (rectRaw === undefined) {
      const aspectRaw = options.optional("aspect");
      const width = wholeNumber(options, "width");
      const height = wholeNumber(options, "height");
      if (aspectRaw !== undefined || width !== undefined || height !== undefined) {
        let aspect: { w: number; h: number } | undefined;
        if (aspectRaw !== undefined) {
          const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(aspectRaw);
          if (match === null) throw new CliError(`--aspect needs W:H like 9:16, got ${JSON.stringify(aspectRaw)}`);
          aspect = { w: Number(match[1]), h: Number(match[2]) };
        }
        if (aspect !== undefined) {
          if (width !== undefined && height !== undefined) target = { width, height };
          else if (width !== undefined) target = { width: even(width), height: even((width * aspect.h) / aspect.w) };
          else if (height !== undefined) target = { width: even((height * aspect.w) / aspect.h), height: even(height) };
          else target = { width: even((curHeight * aspect.w) / aspect.h), height: even(curHeight) }; // aspect alone: the source height constrains
        } else if (width !== undefined && height !== undefined) {
          target = { width: even(width), height: even(height) };
        } else if (width !== undefined) {
          target = { width: even(width), height: even((width * curHeight) / curWidth) };
        } else if (height !== undefined) {
          target = { width: even((height * curWidth) / curHeight), height: even(height) };
        }
      }
    }

    // --- crop alignment / subject following (--fit crop)
    const cropXRaw = options.optional("crop-x");
    let cropX: number | undefined;
    if (cropXRaw !== undefined) {
      cropX = Number(cropXRaw);
      if (!Number.isFinite(cropX) || cropX < -1 || cropX > 1) {
        throw new CliError(`--crop-x must be -1 (left edge) to 1 (right edge), got ${JSON.stringify(cropXRaw)}`);
      }
      if (fitMode !== "crop") throw new CliError("--crop-x needs --fit crop");
    }
    const cropPathFile = options.optional("crop-path");
    let cropKeys: CropKey[] = [];
    if (cropPathFile !== undefined) {
      if (fitMode !== "crop") throw new CliError("--crop-path needs --fit crop");
      if (cropX !== undefined) throw new CliError("--crop-x and --crop-path are mutually exclusive");
      if (!fs.existsSync(cropPathFile)) throw new CliError(`crop-path file not found: ${cropPathFile}`);
      cropKeys = parseCropKeys(fs.readFileSync(cropPathFile, "utf8"), cropPathFile);
    }
    const padFill = options.optional("pad-fill");
    if (padFill !== undefined && padFill !== "color" && padFill !== "blur") {
      throw new CliError(`--pad-fill must be color or blur, got ${JSON.stringify(padFill)}`);
    }
    if (padFill !== undefined && fitMode !== "pad") throw new CliError("--pad-fill needs --fit pad");

    if (duration === undefined && target === undefined && geom.length === 0) {
      throw new CliError("--fit needs --duration, --aspect/--width/--height, --rect, --rotate/--flip or --zoom");
    }

    // --- a still with a zoom: upscale first so the crop window moves in sub-pixel steps
    if (still && zoomDir !== undefined) {
      // (before any rotation in the chain, so it scales the frame as stored)
      const factor = Math.max(1, Math.min(4, 4000 / Math.max(info.width, info.height)));
      if (factor > 1) geom.unshift(`scale=${even(info.width * factor)}:${even(info.height * factor)}:flags=lanczos`);
    }
    if (still && target === undefined) {
      // H.264 4:2:0 needs even sides (stills are often odd).
      geom.push(`scale=${even(curWidth)}:${even(curHeight)}`);
    }

    // --- fast path: a plain duration trim with nothing else to change stream-copies.
    if (!still && geom.length === 0 && target === undefined && method === "trim") {
      await runFfmpeg(["-i", input, "-t", String(duration), "-map", "0", "-c", "copy", output]);
      return output;
    }

    // --- build the video graph (it ends at [vpre]; speed appends setpts after it)
    const graphs: string[] = [];
    const hasTarget = target !== undefined;
    const useBlurBackground = hasTarget && (fitMode === "blur" || (fitMode === "pad" && padFill === "blur"));
    const preChain = geom.length > 0 ? `${geom.join(",")},` : "";

    if (!hasTarget) {
      // rect/rotate/flip/zoom (and/or a retime): one linear chain.
      graphs.push(`[0:v]${geom.length > 0 ? preChain.slice(0, -1) : "null"}[vpre]`);
    } else if (useBlurBackground) {
      // The phone-editor look: a blurred (optionally darkened) cover background with the
      // fitted frame centred on top.
      const { width, height } = target!;
      const darken = fitMode === "blur" ? ",eq=brightness=-0.15" : "";
      graphs.push(`[0:v]${preChain}split[bgsrc][fgsrc]`);
      graphs.push(
        `[bgsrc]scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height},` +
        `gblur=sigma=25${darken}[bg]`,
      );
      graphs.push(`[fgsrc]scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos[fg]`);
      graphs.push(`[bg][fg]overlay=(main_w-overlay_w)/2:(main_h-overlay_h)/2[vpre]`);
    } else {
      const { width, height } = target!;
      let frame: string;
      if (fitMode === "stretch") {
        frame = `scale=${width}:${height}:flags=lanczos,setsar=1`;
      } else if (fitMode === "pad") {
        frame = `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
      } else {
        // crop: scale to cover, then crop. The x offset is centred by default, aligned by
        // --crop-x, or driven by the --crop-path keys (normalised over the cropped span).
        let xExpr = "(iw-ow)/2";
        if (cropX !== undefined) {
          xExpr = `(iw-ow)*${((cropX + 1) / 2).toFixed(3)}`;
        } else if (cropKeys.length > 0) {
          const pixels = cropKeys.map((key) => `${key.x.toFixed(3)}*(iw-ow)`);
          if (cropKeys.length === 1) {
            xExpr = pixels[0]!;
          } else {
            const segment = (index: number): string => {
              const rest = index + 1 < cropKeys.length - 1 ? segment(index + 1) : pixels[pixels.length - 1]!;
              return (
                `if(lte(t,${cropKeys[index + 1]!.t}),${pixels[index]}+(${pixels[index + 1]}-${pixels[index]})` +
                `*(t-${cropKeys[index]!.t})/(${cropKeys[index + 1]!.t}-${cropKeys[index]!.t}),${rest})`
              );
            };
            xExpr = `if(lte(t,${cropKeys[0]!.t}),${pixels[0]},${segment(0)})`;
          }
        }
        frame = `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height}:x='${xExpr}':y=(ih-oh)/2,setsar=1`;
      }
      graphs.push(`[0:v]${preChain}${frame}[vpre]`);
    }

    let videoLabel = "[vpre]";
    if (speedFactor !== undefined) {
      graphs.push(`[vpre]setpts=PTS*${speedFactor}[vout]`);
      videoLabel = "[vout]";
    }

    // --- run it (audio: atempo for speed, passthrough otherwise)
    const args = still ? ["-loop", "1", "-framerate", String(stillFps), "-t", String(duration), "-i", input] : ["-i", input];
    if (info.hasAudio && speedFactor !== undefined) {
      graphs.push(`[0:a]atempo=${(1 / speedFactor).toFixed(6)}[aout]`);
    }
    args.push("-filter_complex", graphs.join(";"), "-map", videoLabel);
    if (info.hasAudio) args.push("-map", speedFactor !== undefined ? "[aout]" : "0:a?");
    if (duration !== undefined) args.push("-t", String(duration));
    args.push("-c:v", "libx264", "-crf", "16");
    if (still) args.push("-pix_fmt", "yuv420p", "-r", String(stillFps));
    args.push(output);
    await runFfmpeg(args);
    return output;
  },
};