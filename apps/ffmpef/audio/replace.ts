/** --replace: swap the audio track entirely; the video stream is copied through.
 *
 *   ffmpef clip.mp4 --replace narration.wav
 */
import * as fs from "node:fs";
import { CliError, isAudioOnlyExt, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

export const replace: Script = {
  name: "replace",
  description: "Swap the audio track entirely with another file; the video stream is copied through.",
  usage: "--replace FILE (or a bare FILE after --replace)",
  async run(input: string, options: Options): Promise<string> {
    const replacement = options.optional("replace") ?? options.positional(0);
    if (!replacement) throw new CliError("missing replacement audio: pass it as --replace FILE");
    if (!fs.existsSync(replacement)) throw new CliError(`replacement file not found: ${replacement}`);
    const info = await probe(replacement);
    if (!info.hasAudio) throw new CliError(`replacement file has no audio: ${replacement}`);

    const output = outputPath(input, "replace", options);
    const args = ["-i", input, "-i", replacement, "-map", "1:a"];
    if (!isAudioOnlyExt(output)) args.push("-map", "0:v?", "-c:v", "copy");
    args.push(output);
    await runFfmpeg(args);
    return output;
  },
};