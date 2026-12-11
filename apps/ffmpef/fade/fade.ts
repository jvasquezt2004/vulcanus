/** --fade: fade a clip in from and/or out to black (or a colour) and silence.
 *
 *   ffmpef clip.mp4 --fade-in 1 --fade-out 2            1 s fade in, 2 s fade out, picture and sound
 *   ffmpef clip.mp4 --fade-out 1.5 --fill white         fade out to white
 *   ffmpef clip.mp4 --fade-in 0.5 --audio-only          only the sound fades (the picture is copied)
 *   ffmpef song.wav --fade-out 3                        audio files fade their sound
 *
 * --fade-in/--fade-out select the script on their own (`--fade` works too); give at least one.
 * The audio fades follow the same timing as the picture, with a gentle (quarter-sine) curve.
 */
import { CliError, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

function seconds(options: Options, name: string): number | undefined {
  if (!options.has(name)) return undefined;
  const value = options.number(name, 0);
  if (!(value > 0)) throw new CliError(`--${name} needs a positive number of seconds, got ${JSON.stringify(options.last(name))}`);
  return value;
}

export const fade: Script = {
  name: "fade",
  triggers: ["fade-in", "fade-out"],
  description: "Fade a clip in and/or out: picture from/to black (or --fill) and sound from/to silence.",
  usage: "--fade-in SECONDS and/or --fade-out SECONDS; [--fill black|white|#RRGGBB, default black]; [--audio-only | --video-only]",
  async run(input: string, options: Options): Promise<string> {
    const info = await probe(input);
    const fadeIn = seconds(options, "fade-in");
    const fadeOut = seconds(options, "fade-out");
    if (fadeIn === undefined && fadeOut === undefined) throw new CliError("--fade needs --fade-in SECONDS and/or --fade-out SECONDS");
    if (options.has("audio-only") && options.has("video-only")) throw new CliError("--audio-only and --video-only exclude each other");
    const duration = info.duration;
    if (duration === undefined) throw new CliError(`cannot read the duration of ${input}`);
    if ((fadeIn ?? 0) + (fadeOut ?? 0) > duration) {
      throw new CliError(`the fades (${(fadeIn ?? 0) + (fadeOut ?? 0)} s) are longer than the clip (${duration.toFixed(2)} s)`);
    }
    const color = options.string("fill", "black");
    if (!/^(#?[0-9a-fA-F]{6}|[a-zA-Z]+)$/.test(color)) throw new CliError(`--fill needs a name or #RRGGBB, got ${JSON.stringify(color)}`);
    const outStart = fadeOut === undefined ? undefined : duration - fadeOut;

    const doVideo = info.hasVideo && !options.has("audio-only");
    const doAudio = info.hasAudio && !options.has("video-only");
    if (!doVideo && !doAudio) throw new CliError(`nothing to fade: ${input} has no ${options.has("video-only") ? "video" : "audio"}`);

    const vf: string[] = [];
    if (fadeIn !== undefined) vf.push(`fade=t=in:st=0:d=${fadeIn}:color=${color}`);
    if (fadeOut !== undefined) vf.push(`fade=t=out:st=${outStart!.toFixed(3)}:d=${fadeOut}:color=${color}`);
    const af: string[] = [];
    if (fadeIn !== undefined) af.push(`afade=t=in:st=0:d=${fadeIn}:curve=qsin`);
    if (fadeOut !== undefined) af.push(`afade=t=out:st=${outStart!.toFixed(3)}:d=${fadeOut}:curve=qsin`);

    const output = outputPath(input, "fade", options);
    const args = ["-i", input];
    if (info.hasVideo) {
      args.push("-map", "0:V:0");
      if (doVideo) args.push("-vf", vf.join(","), "-c:v", "libx264", "-crf", "16");
      else args.push("-c:v", "copy");
    }
    if (info.hasAudio) {
      args.push("-map", "0:a:0");
      if (doAudio) args.push("-af", af.join(","));
      else args.push("-c:a", "copy");
    }
    args.push(output);
    await runFfmpeg(args);
    return output;
  },
};
