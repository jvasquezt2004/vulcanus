/** --loop: repeat a clip a number of times, or until it reaches a target duration.
 *
 *   ffmpef bg_loop.mp4 --loop --times 3
 *   ffmpef texture.mp4 --loop --duration 30
 *   ffmpef wave.mp4 --loop --boomerang --times 4
 *   ffmpef smoke.mp4 --loop --crossfade 1 --duration 60
 *
 * --times counts passes (the clip plays that many times in total); --duration loops until the
 * target and cuts the last pass at it (the two are mutually exclusive, one is required). --boomerang
 * makes each pass forward-then-reversed (video and audio). --crossfade X dissolves each seam into
 * the next pass over X seconds instead of hard-cutting them. A clip without audio loops silent.
 */
import { CliError, outputPath, probe, runFfmpeg, type Options, type Script } from "../src/shared";

export const loop: Script = {
  name: "loop",
  description: "Repeat a clip a number of times or until a target duration, with boomerang passes and crossfaded seams.",
  usage:
    "--times N | --duration SECONDS (required, mutually exclusive; --times counts passes, --duration cuts the last " +
    "pass at the target) [--boomerang each pass plays forward then reversed] [--crossfade SECONDS dissolve the seams]",
  async run(input: string, options: Options): Promise<string> {
    const info = await probe(input);
    if (!info.hasVideo) throw new CliError(`input has no video: ${input}`);
    if (info.duration === undefined) throw new CliError(`could not read the duration of ${input}`);
    const clipDuration = info.duration;

    const timesRaw = options.optional("times");
    const durationRaw = options.optional("duration");
    if (timesRaw !== undefined && durationRaw !== undefined) {
      throw new CliError("--times and --duration are mutually exclusive");
    }
    if (timesRaw === undefined && durationRaw === undefined) {
      throw new CliError("missing --times N or --duration SECONDS");
    }
    let target: number | undefined;
    if (durationRaw !== undefined) {
      target = Number(durationRaw);
      if (!Number.isFinite(target) || target <= 0) {
        throw new CliError(`--duration needs a positive number of seconds, got ${JSON.stringify(durationRaw)}`);
      }
    }

    const crossfadeRaw = options.optional("crossfade");
    const crossfade = crossfadeRaw === undefined ? 0 : Number(crossfadeRaw);
    if (!Number.isFinite(crossfade) || crossfade < 0) {
      throw new CliError(`--crossfade needs a non-negative number of seconds, got ${JSON.stringify(crossfadeRaw)}`);
    }
    if (crossfade > 0 && crossfade >= clipDuration) {
      throw new CliError(`--crossfade ${crossfade} must be shorter than the clip (${clipDuration}s)`);
    }
    const boomerang = options.has("boomerang");

    // How many passes the wall of copies needs.
    let passes: number;
    if (timesRaw !== undefined) {
      const times = Number(timesRaw);
      if (!Number.isInteger(times) || times < 1) {
        throw new CliError(`--times needs a whole number of passes of at least 1, got ${JSON.stringify(timesRaw)}`);
      }
      // --times counts boomerang passes: one of those is a forward + a reversed run.
      passes = times * (boomerang ? 2 : 1);
    } else {
      passes = crossfade > 0
        ? Math.ceil((target! - crossfade) / (clipDuration - crossfade))
        : Math.ceil(target! / clipDuration);
      if (boomerang && passes % 2 === 1) passes += 1;
    }
    passes = Math.max(1, passes);

    const output = outputPath(input, "loop", options);
    // One input copy per pass: acrossfade (unlike xfade) misbehaves on streams split from a
    // single decode, and short loop clips decode many times over without breaking a sweat.
    const args: string[] = [];
    for (let i = 0; i < passes; i++) args.push("-i", input);
    const filters: string[] = [];
    const videoLabels: string[] = [];
    const audioLabels: string[] = [];
    for (let i = 0; i < passes; i++) {
      const backwards = boomerang && i % 2 === 1;
      filters.push(`[${i}:v]setpts=PTS-STARTPTS${backwards ? ",reverse" : ""}[v${i}]`);
      videoLabels.push(`[v${i}]`);
      if (info.hasAudio) {
        filters.push(`[${i}:a]asetpts=PTS-STARTPTS${backwards ? ",areverse" : ""}[a${i}]`);
        audioLabels.push(`[a${i}]`);
      }
    }

    if (crossfade === 0) {
      // Hard cuts: one concat pass stitches the copies back together.
      if (passes === 1) {
        filters.push(`${videoLabels[0]}null[vout]`);
      } else {
        const streams = info.hasAudio ? videoLabels.map((v, i) => `${v}${audioLabels[i]}`).join("") : videoLabels.join("");
        filters.push(`${streams}concat=n=${passes}:v=1:a=${info.hasAudio ? 1 : 0}[vout]${info.hasAudio ? "[aout]" : ""}`);
      }
    } else {
      // Dissolves: xfade (and acrossfade) overlap each pass with the next one by --crossfade.
      let current = videoLabels[0]!;
      for (let i = 1; i < passes; i++) {
        const out = i === passes - 1 ? "vout" : `x${i}`;
        const offset = (i * (clipDuration - crossfade)).toFixed(4);
        filters.push(`${current}${videoLabels[i]}xfade=transition=fade:duration=${crossfade}:offset=${offset}[${out}]`);
        current = `[${out}]`;
      }
      if (passes === 1) filters.push(`${videoLabels[0]}null[vout]`);
      if (info.hasAudio) {
        let aCurrent = audioLabels[0]!;
        for (let i = 1; i < passes; i++) {
          const out = i === passes - 1 ? "aout" : `xa${i}`;
          filters.push(`${aCurrent}${audioLabels[i]}acrossfade=d=${crossfade}[${out}]`);
          aCurrent = `[${out}]`;
        }
      }
    }

    args.push("-filter_complex", filters.join(";"), "-map", "[vout]");
    if (info.hasAudio) args.push("-map", "[aout]");
    if (target !== undefined) args.push("-t", String(target));
    args.push(output);
    await runFfmpeg(args);
    return output;
  },
};
