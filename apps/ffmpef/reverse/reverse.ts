/** --reverse: play a clip backwards, video and audio.
 *
 *   ffmpef input.mp4 --reverse
 *   ffmpef input.mp4 --reverse --no-audio -o backwards.mp4
 *
 * The video runs through ffmpeg's reverse filter and the audio through areverse; --no-audio
 * delivers the video without any audio. reverse buffers the whole clip in memory, so it suits
 * short footage rather than features.
 */
import { CliError, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

export const reverse: Script = {
  name: "reverse",
  description: "Play a clip backwards (video and audio reversed); --no-audio drops the sound.",
  usage: "[--no-audio deliver the video without any audio] [-o OUT] (buffers the whole clip in memory)",
  async run(input: string, options: Options): Promise<string> {
    const info = await probe(input);
    if (!info.hasVideo) throw new CliError(`input has no video: ${input}`);

    const output = outputPath(input, "reverse", options);
    const args = ["-i", input, "-vf", "reverse"];
    if (options.has("no-audio")) {
      args.push("-an");
    } else {
      args.push("-af", "areverse"); // harmless when the input has no audio
    }
    args.push(output);
    await runFfmpeg(args);
    return output;
  },
};
