/** --music: a music bed under the clip's audio, ducked while the clip speaks.
 *
 *   ffmpef clip.mp4 --music bed.mp3                                  bed under speech, ducked
 *   ffmpef clip.mp4 --music bed.mp3 --music-volume -18 --music-fade-out 3
 *   ffmpef clip.mp4 --music bed.mp3 --duck --duck-threshold -30 --duck-release 250
 *
 * The bed loops to the clip's length and fades out at the end; the voice is never touched.
 */
import * as fs from "node:fs";
import { audioSource, CliError, isAudioOnlyExt, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

/** sidechaincompress/acompressor thresholds are linear, not dB. */
const dbToLinear = (db: number): number => Math.pow(10, db / 20);

export const music: Script = {
  name: "music",
  description: "Add a music bed under the clip's audio, ducked while the clip speaks.",
  usage: "--music FILE; ducking is on by default (--no-duck to disable); --duck-threshold <dB> (default -30); --duck-release <ms> (default 250); --duck-ratio (default 5); --music-volume <dB> (default -18); --music-fade-out <seconds> (default 3)",
  async run(input: string, options: Options): Promise<string> {
    const musicFile = options.optional("music") ?? options.positional(0);
    if (!musicFile) throw new CliError("missing music file: pass it as --music FILE");
    if (!fs.existsSync(musicFile)) throw new CliError(`music file not found: ${musicFile}`);

    const duck = !options.has("no-duck");
    const musicVolume = options.number("music-volume", -18);
    const fadeOut = options.range("music-fade-out", options.number("music-fade-out", 3), 0, 600);
    const duckThreshold = options.range("duck-threshold", options.number("duck-threshold", -30), -60, 0);
    const duckRelease = options.range("duck-release", options.number("duck-release", 250), 1, 9000);
    const duckRatio = options.range("duck-ratio", options.number("duck-ratio", 5), 1, 20);

    const clip = await probe(input);
    if (!clip.hasAudio) throw new CliError(`input has no audio: ${input}`);
    if (clip.duration === undefined) throw new CliError(`could not read the duration of ${input}`);
    const bed = await probe(musicFile);
    if (!bed.hasAudio) throw new CliError(`music file has no audio: ${musicFile}`);

    const source = audioSource(options);
    const parts = [
      // Every filter output must be connected: only split off the sidechain when ducking.
      duck ? `[${source}]asplit=2[voice][sidechain]` : `[${source}]anull[voice]`,
      `[1:a]volume=${musicVolume}dB[bed]`,
      duck
        ? `[bed][sidechain]sidechaincompress=threshold=${dbToLinear(duckThreshold).toFixed(5)}:ratio=${duckRatio}:attack=20:release=${duckRelease}[ducked]`
        : "[bed]anull[ducked]",
      "[voice][ducked]amix=inputs=2:normalize=0[mixed]",
    ];
    if (fadeOut > 0) {
      const start = Math.max(0, clip.duration - fadeOut);
      parts.push(`[mixed]afade=t=out:st=${start.toFixed(3)}:d=${fadeOut}[aout]`);
    } else {
      parts.push("[mixed]anull[aout]");
    }

    const output = outputPath(input, "music", options);
    const args = ["-i", input, "-stream_loop", "-1", "-i", musicFile, "-filter_complex", parts.join(";"), "-map", "[aout]"];
    if (!isAudioOnlyExt(output)) {
      args.push("-map", "0:v?", "-c:v", "copy");
    }
    args.push("-t", clip.duration!.toFixed(3), output);
    await runFfmpeg(args);
    return output;
  },
};