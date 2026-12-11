/** --extract: pull the audio track out of a file (no video in the output).
 *
 *   ffmpef interview.mp4 --extract -o interview.wav
 */
import { audioSource, CliError, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

export const extract: Script = {
  name: "extract",
  description: "Extract the audio track (no video in the output); picks the stream given by --audio-stream.",
  async run(input: string, options: Options): Promise<string> {
    const info = await probe(input);
    if (!info.hasAudio) throw new CliError(`input has no audio: ${input}`);
    const output = outputPath(input, "extract", options);
    await runFfmpeg(["-i", input, "-map", audioSource(options), "-vn", output]);
    return output;
  },
};