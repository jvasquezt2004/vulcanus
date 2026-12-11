/** --cut: cut one clip or several segments (joined) out of a video or audio file.
 *
 *   ffmpef input.mp4 --cut --start 00:00:10 --end 00:00:25
 *   ffmpef input.mp4 --cut --segments 0:05-0:12,1:00-1:20 -o highlights.mp4
 *   ffmpef input.mp4 --cut --start 3.5 --duration 10 --accurate
 *   ffmpef talk.wav --cut --start 1.2345 --end 2.3456 --accurate -o part.wav   # sample-exact
 *   ffmpef talk.mp4 --cut --start 1:00 --end 2:00 -o part.wav                  # audio out
 *
 * Times are seconds, `M:SS` or `H:MM:SS`, with optional fractions. Without --accurate the cut
 * is a fast stream copy (edges land on keyframes/samples as the container allows); with
 * --accurate the result is re-encoded so the cut is frame- and sample-exact. Several segments
 * are joined into one output. An audio-only output path (e.g. part.wav) extracts the audio.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CliError, isAudioOnlyExt, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

/** One cut piece of the input, in seconds. */
interface Segment {
  start: number;
  end: number;
}

/** A time like `12`, `1.5`, `1:30`, `00:00:10` or `1:02:03.5`, in seconds. */
function parseTime(raw: string, flag: string): number {
  const value = raw.trim();
  if (!/^\d+(?:\.\d+)?(?::\d+(?:\.\d+)?)*$/.test(value)) {
    throw new CliError(`--${flag} needs a time like 12, 1:30 or 1:02:03.5, got ${JSON.stringify(raw)}`);
  }
  let seconds = 0;
  for (const part of value.split(":")) seconds = seconds * 60 + Number(part);
  return seconds;
}

/** `START-END,START-END,...` segment list (times parsed like --start). */
function parseSegments(raw: string): Segment[] {
  const segments = raw.split(",").map((entry, index): Segment => {
    const parts = entry.trim().split("-");
    if (parts.length !== 2) {
      throw new CliError(`--segments needs START-END pairs, got ${JSON.stringify(entry)} (segment ${index + 1})`);
    }
    const start = parseTime(parts[0]!, "segments");
    const end = parseTime(parts[1]!, "segments");
    if (end <= start) {
      throw new CliError(`--segments needs END after START, got ${JSON.stringify(entry)} (segment ${index + 1})`);
    }
    return { start, end };
  });
  if (segments.length === 0) throw new CliError("--segments needs at least one START-END pair");
  return segments;
}

/** The -map arguments for an output: audio only for audio containers, otherwise both. */
function mapArgs(output: string): string[] {
  return isAudioOnlyExt(output) ? ["-map", "0:a?"] : ["-map", "0:v?", "-map", "0:a?"];
}

export const cut: Script = {
  name: "cut",
  description: "Cut a clip or join several segments of a video or audio file; --accurate re-encodes for frame/sample-exact cuts.",
  usage:
    "--start TIME (--end TIME | --duration SECONDS) | --segments START-END,START-END,... (joined into one output); " +
    "TIME is 12, 1:30 or 1:02:03.5 (fractions allowed); --accurate re-encodes (default: fast stream copy)",
  async run(input: string, options: Options): Promise<string> {
    const output = outputPath(input, "cut", options);
    const accurate = options.has("accurate");
    const info = await probe(input);
    if (!info.hasVideo && !info.hasAudio) throw new CliError(`input has no audio or video: ${input}`);

    let segments: Segment[];
    const segmentsRaw = options.optional("segments");
    if (segmentsRaw !== undefined) {
      if (options.has("start") || options.has("end") || options.has("duration")) {
        throw new CliError("--segments cannot be combined with --start/--end/--duration");
      }
      segments = parseSegments(segmentsRaw);
    } else {
      const start = parseTime(options.string("start"), "start");
      if (info.duration !== undefined && start >= info.duration) {
        throw new CliError(`--start ${start}s is past the end of the ${info.duration.toFixed(2)}s input`);
      }
      const end = options.optional("end");
      const duration = options.optional("duration");
      if (end !== undefined && duration !== undefined) {
        throw new CliError("--end and --duration are mutually exclusive; pass one of them");
      }
      if (end === undefined && duration === undefined) {
        throw new CliError("--cut needs --end or --duration");
      }
      let endSec: number;
      if (end !== undefined) {
        endSec = parseTime(end, "end");
        if (endSec <= start) throw new CliError(`--end must be after --start, got ${end}s vs ${start}s`);
      } else {
        const length = Number(duration);
        if (!Number.isFinite(length) || length <= 0) {
          throw new CliError(`--duration needs a positive number of seconds, got ${JSON.stringify(duration)}`);
        }
        endSec = start + length;
      }
      segments = [{ start, end: endSec }];
    }

    // An audio-only output re-encodes the audio (stream copy cannot put e.g. AAC in a WAV);
    // everything else follows --accurate.
    const audioOnlyOut = isAudioOnlyExt(output);
    const reencode = accurate || audioOnlyOut;

    if (segments.length === 1) {
      const { start, end } = segments[0]!;
      const args = ["-ss", String(start), "-i", input, "-t", String(end - start)];
      if (reencode) {
        args.push(...mapArgs(output));
        if (!audioOnlyOut) args.push("-c:v", "libx264", "-crf", "16");
      } else {
        args.push("-c", "copy", ...mapArgs(output));
      }
      await runFfmpeg([...args, output]);
      return output;
    }

    if (reencode) {
      // One encode: trim each segment out of the input and concat them.
      const video = info.hasVideo && !audioOnlyOut;
      const audio = info.hasAudio;
      const parts: string[] = [];
      segments.forEach((segment, index) => {
        if (video) parts.push(`[0:v]trim=start=${segment.start}:end=${segment.end},setpts=PTS-STARTPTS[v${index}]`);
        if (audio) parts.push(`[0:a]atrim=start=${segment.start}:end=${segment.end},asetpts=PTS-STARTPTS[a${index}]`);
      });
      if (video) parts.push(`${segments.map((_s, i) => `[v${i}]`).join("")}concat=n=${segments.length}:v=1:a=0[vout]`);
      if (audio) parts.push(`${segments.map((_s, i) => `[a${i}]`).join("")}concat=n=${segments.length}:v=0:a=1[aout]`);
      const args = ["-i", input, "-filter_complex", parts.join(";")];
      if (video) args.push("-map", "[vout]");
      if (audio) args.push("-map", "[aout]");
      if (video) args.push("-c:v", "libx264", "-crf", "16");
      await runFfmpeg([...args, output]);
      return output;
    }

    // Fast copy of several segments: copy each to a temp file, then concat (demuxer, stream copy).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ffmpef-cut-"));
    try {
      const parts: string[] = [];
      for (const [index, segment] of segments.entries()) {
        const part = path.join(dir, `part${index}${path.extname(output) || ".mp4"}`);
        await runFfmpeg([
          "-ss", String(segment.start), "-i", input, "-t", String(segment.end - segment.start),
          "-c", "copy", ...mapArgs(output), part,
        ]);
        parts.push(`file '${part.replaceAll("'", "'\\''")}'`);
      }
      const list = path.join(dir, "list.txt");
      fs.writeFileSync(list, `${parts.join("\n")}\n`);
      await runFfmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", output]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return output;
  },
};