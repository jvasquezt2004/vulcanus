/** --check-interlace: report whether a video is interlaced (no output file).
 *
 *   ffmpef old_tape.mov --check-interlace
 *   # interlaced (tff): multi-frame: TFF 25, BFF 0, progressive 0, undetermined 0; ...
 *
 * Uses ffmpeg's idet filter (the same detector ffprobe exposes) and prints one report line
 * to stdout; the exit code stays 0 for any verdict (2 for bad input/arguments).
 */
import { CliError, probe, type Options, type Script } from "../src/shared";
import { detectInterlace, interlaceReport } from "./detect";

export const checkInterlace: Script = {
  name: "check-interlace",
  normalizeAudio: false,
  description: "Detect interlacing with the idet filter and print the verdict (interlaced/progressive/mixed/undetermined); no output file.",
  usage: "no options; prints one report line (verdict, field order and the idet counts) to stdout",
  async run(input: string, _options: Options): Promise<string> {
    const info = await probe(input);
    if (!info.hasVideo) throw new CliError(`input has no video: ${input}`);
    // The CLI prints the return value; the report is the result.
    return interlaceReport(await detectInterlace(input));
  },
};