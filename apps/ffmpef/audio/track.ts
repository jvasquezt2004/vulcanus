/** --track: export one audio stream per stem file, named and tagged, over the input's video.
 *
 *   ffmpef pic.mov --track music.wav --track fx.wav --track-name Dialogue --track-name Music \
 *     --track-lang eng --track-lang eng -o stems.mov
 *
 * The input contributes its video (its own audio is not mapped); each --track file becomes
 * one audio stream. --track-name / --track-lang apply to streams by position.
 */
import * as fs from "node:fs";
import { CliError, isAudioOnlyExt, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

export const track: Script = {
  name: "track",
  description: "Write one named, tagged audio stream per --track stem file over the input's video.",
  usage: "--track FILE repeats; --track-name NAME and --track-lang LANG repeat per stream",
  async run(input: string, options: Options): Promise<string> {
    const tracks = options.all("track");
    if (tracks.length === 0) throw new CliError("nothing to do: pass --track FILE for each stem");
    const names = options.all("track-name");
    const langs = options.all("track-lang");
    for (const stem of tracks) {
      if (!fs.existsSync(stem)) throw new CliError(`track file not found: ${stem}`);
      const info = await probe(stem);
      if (!info.hasAudio) throw new CliError(`track file has no audio: ${stem}`);
    }

    const output = outputPath(input, "track", options);
    const args = ["-i", input];
    for (const stem of tracks) args.push("-i", stem);
    if (!isAudioOnlyExt(output)) args.push("-map", "0:v?", "-c:v", "copy");
    tracks.forEach((_, i) => args.push("-map", `${i + 1}:a`));
    for (let i = 0; i < tracks.length; i++) {
      if (names[i] !== undefined) args.push("-metadata:s:a:" + i, `title=${names[i]}`);
      if (langs[i] !== undefined) args.push("-metadata:s:a:" + i, `language=${langs[i]}`);
    }
    args.push(output);
    await runFfmpeg(args);
    return output;
  },
};