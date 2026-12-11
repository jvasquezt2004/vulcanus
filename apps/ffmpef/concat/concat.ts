/** --concat: join different clips end to end into one file.
 *
 *   ffmpef intro.mp4 interview.mov broll.mp4 --concat -o joined.mp4
 *   ffmpef a.mp4 b.mp4 --concat --crossfade 0.5                     half-second dissolve between clips
 *   ffmpef a.mp4 phone_vertical.mov --concat --fit blur --width 1920 --height 1080
 *
 * The first file is the input; every other bare file joins it, in order. Clips may differ in
 * size, rotation, frame rate, codec and audio: each is fitted into one frame (the first clip's
 * displayed size unless --width/--height; --fit pad letterboxes, crop fills, blur puts a blurred
 * copy behind), resampled to one frame rate (the first clip's unless --fps), and its audio
 * converted to 48 kHz stereo; a clip without audio contributes silence. --crossfade dissolves the
 * picture and crossfades the sound between neighbours (each overlap shortens the result).
 */
import * as fs from "node:fs";
import { CliError, outputPath, standardLayout, runFfmpeg, type Options, type Script } from "../src/shared";
import { inspect, type MediaInfo } from "../inspect/probe";

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

/** The filter that fits one clip's frames into width x height. */
export function fitChain(mode: "pad" | "crop" | "blur", width: number, height: number, label: string, out: string): string[] {
  if (mode === "crop") {
    return [`${label}scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height},setsar=1${out}`];
  }
  if (mode === "pad") {
    return [`${label}scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1${out}`];
  }
  const id = out.slice(1, -1);
  return [
    `${label}split[${id}_bgsrc][${id}_fgsrc]`,
    `[${id}_bgsrc]scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height},gblur=sigma=25,eq=brightness=-0.15[${id}_bg]`,
    `[${id}_fgsrc]scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos[${id}_fg]`,
    `[${id}_bg][${id}_fg]overlay=(main_w-overlay_w)/2:(main_h-overlay_h)/2,setsar=1${out}`,
  ];
}

export const concat: Script = {
  name: "concat",
  description: "Join different clips end to end (sizes, rates, codecs and audio may differ: each is fitted to one frame, rate and 48 kHz stereo), with an optional crossfade.",
  usage:
    "ffmpef A.mp4 B.mov [more files] --concat [--width N --height N, default A's frame] [--fps N, default A's] " +
    "[--fit pad|crop|blur, default pad] [--crossfade SECONDS] [-o OUT] (default <A>_concat.mp4)",
  async run(input: string, options: Options): Promise<string> {
    const files = [input, ...options.positionals];
    if (files.length < 2) throw new CliError("--concat needs at least two files: ffmpef A.mp4 B.mp4 --concat");
    const infos: MediaInfo[] = [];
    for (const file of files) {
      if (!fs.existsSync(file)) throw new CliError(`input file not found: ${file}`);
      const info = inspect(file);
      const video = info.video.find((stream) => !stream.attached_pic);
      if (video === undefined) throw new CliError(`input has no video: ${file}`);
      if (info.duration === undefined || info.duration <= 0) throw new CliError(`cannot read the duration of ${file}`);
      infos.push(info);
    }
    const firstVideo = infos[0]!.video.find((stream) => !stream.attached_pic)!;
    const fitMode = (options.all("fit").at(-1) ?? "pad") as "pad" | "crop" | "blur";
    if (!["pad", "crop", "blur"].includes(fitMode)) throw new CliError(`--fit must be pad, crop or blur, got ${JSON.stringify(fitMode)}`);
    const width = even(options.number("width", firstVideo.display_width ?? 1920));
    const height = even(options.number("height", firstVideo.display_height ?? 1080));
    const fps = options.number("fps", firstVideo.fps ?? 30);
    if (!(fps > 0 && fps <= 240)) throw new CliError(`--fps must be between 0 and 240, got ${fps}`);
    const crossfade = options.number("crossfade", 0);
    const durations = infos.map((info) => info.duration!);
    if (crossfade < 0) throw new CliError(`--crossfade must not be negative, got ${crossfade}`);
    if (crossfade > 0 && durations.some((duration) => duration <= crossfade * 2)) {
      throw new CliError(`--crossfade ${crossfade} is too long: every clip must last more than twice the crossfade`);
    }

    const graph: string[] = [];
    files.forEach((_file, i) => {
      const duration = durations[i]!;
      graph.push(`[${i}:V:0]setpts=PTS-STARTPTS,fps=${fps},trim=duration=${duration.toFixed(3)}[vin${i}]`);
      graph.push(...fitChain(fitMode, width, height, `[vin${i}]`, `[vfit${i}]`));
      graph.push(`[vfit${i}]format=yuv420p,settb=AVTB[v${i}]`);
      const audio = infos[i]!.audio[0];
      if (audio !== undefined) {
        const relabel = audio.layout === undefined ? undefined : standardLayout(audio.layout);
        const map = relabel !== undefined ? `channelmap=channel_layout=${relabel},` : "";
        graph.push(
          `[${i}:a:0]${map}aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS,` +
            `apad,atrim=duration=${duration.toFixed(3)}[a${i}]`,
        );
      } else {
        graph.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${duration.toFixed(3)}[a${i}]`);
      }
    });

    if (crossfade > 0) {
      let video = "[v0]";
      let audio = "[a0]";
      let elapsed = durations[0]!;
      for (let i = 1; i < files.length; i++) {
        const offset = elapsed - crossfade;
        const last = i === files.length - 1;
        graph.push(`${video}[v${i}]xfade=transition=fade:duration=${crossfade}:offset=${offset.toFixed(3)}${last ? "[vout]" : `[vx${i}]`}`);
        graph.push(`${audio}[a${i}]acrossfade=d=${crossfade}${last ? "[aout]" : `[ax${i}]`}`);
        video = `[vx${i}]`;
        audio = `[ax${i}]`;
        elapsed = offset + durations[i]!;
      }
    } else {
      graph.push(`${files.map((_file, i) => `[v${i}][a${i}]`).join("")}concat=n=${files.length}:v=1:a=1[vout][aout]`);
    }

    const parsed = outputPath(input, "concat", options);
    const output = options.has("out") || options.has("o") ? parsed : parsed.replace(/\.[^./]*$/, ".mp4");
    const args: string[] = [];
    for (const file of files) args.push("-i", file);
    args.push(
      "-filter_complex", graph.join(";"),
      "-map", "[vout]", "-map", "[aout]",
      "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(fps),
      "-c:a", "aac", "-b:a", "192k",
      "-movflags", "+faststart",
      output,
    );
    await runFfmpeg(args);
    return output;
  },
};
