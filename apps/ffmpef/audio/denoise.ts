/** --denoise: background noise reduction with the FFT denoiser (afftdn). */
import { applyAudioFilter, type Options, type Script } from "../src/shared";

const NOISE_TYPES = ["white", "vinyl", "shellac", "custom"] as const;

export const denoise: Script = {
  name: "denoise",
  description: "Reduce background noise with an FFT denoiser.",
  usage: "--nr <dB> reduction amount 0.01-97 (default 12); --floor <dB> noise floor -80..-20 (default -50); --noise white|vinyl|shellac|custom (default white)",
  run(input: string, options: Options): Promise<string> {
    const nr = options.range("nr", options.number("nr", 12), 0.01, 97);
    const floor = options.range("floor", options.number("floor", -50), -80, -20);
    const noise = options.pick("noise", NOISE_TYPES, "white");
    const filter = `afftdn=nr=${nr}:noise_floor=${floor}:noise_type=${noise}`;
    return applyAudioFilter(input, "denoise", options, filter);
  },
};