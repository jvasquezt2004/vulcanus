/** --probe: what a media file holds, as JSON on stdout (the bundled ffmpeg has no ffprobe).
 *
 *   ffmpef clip.mp4 --probe                  container, duration, every stream
 *   ffmpef broadcast.mxf --probe --interlace also run idet: is the picture really interlaced?
 *
 * Video streams report the coded and display size (after the rotation tag), rate, pixel
 * format and bit depth, colour tags with an `hdr` verdict (pq / hlg), the field order the
 * stream declares, and rotation; audio streams the codec, rate, layout and channel count.
 */
import * as fs from "node:fs";
import { CliError, channelCount, ffmpegBinary, standardLayout, type Options, type Script } from "../src/shared";
import { detectInterlace } from "../deinterlace/detect";

export interface VideoStream {
  index: number;
  codec: string;
  profile?: string;
  pix_fmt?: string;
  bit_depth?: number;
  width?: number;
  height?: number;
  /** The frame as players show it (width/height swapped for a 90/270 rotation tag). */
  display_width?: number;
  display_height?: number;
  sar?: string;
  dar?: string;
  fps?: number;
  bitrate_kbps?: number;
  /** Rotation tag in degrees (players rotate by it), 0 when none. */
  rotation: number;
  color: { range?: string; matrix?: string; primaries?: string; transfer?: string };
  /** "pq" (HDR10/PQ), "hlg", or null for SDR. */
  hdr: "pq" | "hlg" | null;
  /** What the stream declares: progressive, tff, bff, or null when it does not say. */
  field_order: "progressive" | "tff" | "bff" | null;
  /** A cover-art picture, not a moving stream. */
  attached_pic: boolean;
  language?: string;
  default: boolean;
}

export interface AudioStream {
  index: number;
  codec: string;
  profile?: string;
  sample_rate?: number;
  layout?: string;
  channels?: number;
  sample_fmt?: string;
  bitrate_kbps?: number;
  language?: string;
  default: boolean;
  /** Set when encoders reject this layout; ffmpef scripts relabel it to this one on the fly. */
  relabelled_as?: string;
}

export interface SubtitleStream {
  index: number;
  codec: string;
  language?: string;
  default: boolean;
}

export interface MediaInfo {
  file: string;
  size_bytes: number;
  container: string;
  duration?: number;
  start?: number;
  bitrate_kbps?: number;
  video: VideoStream[];
  audio: AudioStream[];
  subtitles: SubtitleStream[];
  /** Data/attachment streams (timecode, fonts, Dolby Vision RPU...), as ffmpeg names them. */
  other: { index: number; type: string; codec: string }[];
}

/** Split on commas that are not inside parentheses or brackets. */
function topLevelFields(text: string): string[] {
  const fields: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
    if (char === "," && depth === 0) {
      fields.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim() !== "") fields.push(current.trim());
  return fields;
}

const kbps = (fields: string[]): number | undefined => {
  const match = fields.map((field) => /^(\d+(?:\.\d+)?) kb\/s/.exec(field)).find(Boolean);
  return match ? Number(match[1]) : undefined;
};

/** Parse the `ffmpeg -i` report of one file. */
export function parseReport(file: string, text: string): MediaInfo {
  const container = /Input #0, ([^,]+(?:,[^,\s']+)*), from/.exec(text)?.[1] ?? "unknown";
  const duration = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(text);
  const start = /start:\s*(-?\d+(?:\.\d+)?)/.exec(text);
  const total = /Duration:[^\n]*bitrate:\s*(\d+) kb\/s/.exec(text);
  const info: MediaInfo = {
    file,
    size_bytes: fs.statSync(file).size,
    container,
    duration: duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : undefined,
    start: start ? Number(start[1]) : undefined,
    bitrate_kbps: total ? Number(total[1]) : undefined,
    video: [],
    audio: [],
    subtitles: [],
    other: [],
  };

  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const header = /^\s*Stream #0:(\d+)(?:\[[^\]]*\])?(?:\((\w+)\))?: (\w+): (.*)$/.exec(lines[i]!);
    if (!header) continue;
    const index = Number(header[1]);
    const language = header[2] && header[2] !== "und" ? header[2] : undefined;
    const kind = header[3]!;
    const rest = header[4]!;
    const isDefault = /\(default\)/.test(rest);
    // This stream's indented block (metadata, side data) runs until the next stream line.
    let block = "";
    for (let j = i + 1; j < lines.length && !/^\s*Stream #/.test(lines[j]!) && /^\s{4,}/.test(lines[j]!); j++) block += `${lines[j]}\n`;
    const fields = topLevelFields(rest.replace(/\s*\((default|forced|attached pic|visual impaired|hearing impaired)\)/g, ""));
    const [codecField = "unknown"] = fields;
    const codec = codecField.split(" ")[0]!;
    const profile = /^\S+ \(([^)]+)\)/.exec(codecField)?.[1];

    if (kind === "Video") {
      const pixField = fields.find((field) => /^[a-z0-9]+(\(.*\))?$/.test(field) && /^(yuv|rgb|gbr|nv|p0|ayuv|ya|abgr|bgra|argb|rgba|gray|mono|x2|bgr)/.test(field));
      const pix = pixField ? /^([a-z0-9]+)(?:\((.*)\))?$/.exec(pixField) : null;
      const colorParts = pix?.[2]?.split(",").map((part) => part.trim()) ?? [];
      const color: VideoStream["color"] = {};
      let fieldOrder: VideoStream["field_order"] = null;
      for (const part of colorParts) {
        if (part === "tv" || part === "pc") color.range = part;
        else if (part === "progressive") fieldOrder = "progressive";
        else if (part === "top first" || part === "top coded first (swapped)") fieldOrder = "tff";
        else if (part === "bottom first" || part === "bottom coded first (swapped)") fieldOrder = "bff";
        else if (/^[\w-]+(\/[\w-]+\/[\w-]+)?$/.test(part)) {
          const [matrix, primaries = matrix, transfer = matrix] = part.split("/");
          Object.assign(color, { matrix, primaries, transfer });
        }
      }
      const dims = fields.map((field) => /^(\d+)x(\d+)(?: \[SAR (\d+:\d+) DAR (\d+:\d+)\])?/.exec(field)).find(Boolean);
      const sarDar = /SAR (\d+:\d+) DAR (\d+:\d+)/.exec(rest);
      const fps = fields.map((field) => /^(\d+(?:\.\d+)?) fps$/.exec(field)).find(Boolean);
      const rotationMatch = /rotation of (-?\d+(?:\.\d+)?) degrees/.exec(block);
      // ffmpeg reports the display matrix's counter-clockwise angle; players rotate the other way.
      const rotation = rotationMatch ? ((Math.round(-Number(rotationMatch[1])) % 360) + 360) % 360 : 0;
      const width = dims ? Number(dims[1]) : undefined;
      const height = dims ? Number(dims[2]) : undefined;
      const swapped = rotation === 90 || rotation === 270;
      const depth = pix ? /(\d+)(le|be)$/.exec(pix[1]!)?.[1] : undefined;
      const transfer = color.transfer ?? "";
      info.video.push({
        index,
        codec,
        profile,
        pix_fmt: pix?.[1],
        bit_depth: pix ? (depth ? Number(depth) : 8) : undefined,
        width,
        height,
        display_width: swapped ? height : width,
        display_height: swapped ? width : height,
        sar: sarDar?.[1],
        dar: sarDar?.[2],
        fps: fps ? Number(fps[1]) : undefined,
        bitrate_kbps: kbps(fields),
        rotation,
        color,
        hdr: /smpte2084/.test(transfer) ? "pq" : /arib-std-b67/.test(transfer) ? "hlg" : null,
        field_order: fieldOrder,
        attached_pic: /\(attached pic\)/.test(rest),
        language,
        default: isDefault,
      });
    } else if (kind === "Audio") {
      const rateAt = fields.findIndex((field) => /^\d+ Hz$/.test(field));
      const layout = rateAt >= 0 ? fields[rateAt + 1] : undefined;
      const sampleFmt = rateAt >= 0 ? fields[rateAt + 2] : undefined;
      const relabel = layout === undefined ? undefined : standardLayout(layout);
      info.audio.push({
        index,
        codec,
        profile,
        sample_rate: rateAt >= 0 ? Number(fields[rateAt]!.split(" ")[0]) : undefined,
        layout,
        channels: channelCount(layout) ?? (layout ? channelsOf(layout) : undefined),
        sample_fmt: sampleFmt !== undefined && !/kb\/s/.test(sampleFmt) ? sampleFmt.split(" ")[0] : undefined,
        bitrate_kbps: kbps(fields),
        language,
        default: isDefault,
        ...(relabel !== undefined ? { relabelled_as: relabel } : {}),
      });
    } else if (kind === "Subtitle") {
      info.subtitles.push({ index, codec, language, default: isDefault });
    } else {
      info.other.push({ index, type: kind.toLowerCase(), codec });
    }
  }
  return info;
}

/** Channel counts for the named layouts channelCount does not cover (quad, 2.1, 6.1, ...). */
function channelsOf(layout: string): number | undefined {
  const named: Record<string, number> = { "2.1": 3, "3.0": 3, "3.0(back)": 3, quad: 4, "quad(side)": 4, "4.0": 4, "4.1": 5, "5.0": 5, "5.0(side)": 5, "6.0": 6, "6.1": 7, "7.0": 7, "7.1(wide)": 8, "7.1(wide-side)": 8, downmix: 2 };
  return named[layout];
}

/** Read and parse one file's report. */
export function inspect(file: string): MediaInfo {
  const proc = Bun.spawnSync([ffmpegBinary(), "-hide_banner", "-nostdin", "-i", file]);
  const text = proc.stderr.toString();
  if (!/Input #0/.test(text)) {
    const reason = text.trim().split("\n").pop() ?? "unreadable";
    throw new CliError(`cannot read ${file}: ${reason}`);
  }
  return parseReport(file, text);
}

export const probeScript: Script = {
  name: "probe",
  description: "Report what a media file holds as JSON: container, duration, every stream (size, rate, codec, pixel format, colour/HDR, field order, rotation, audio layout).",
  normalizeAudio: false,
  usage: "[--interlace] also runs idet on the picture (the declared field order is often wrong) and adds its verdict",
  async run(input: string, options: Options): Promise<string> {
    const info: MediaInfo & { interlace?: unknown } = inspect(input);
    if (options.has("interlace") && info.video.some((stream) => !stream.attached_pic)) {
      info.interlace = await detectInterlace(input);
    }
    console.log(JSON.stringify(info, null, 2));
    return "";
  },
};
