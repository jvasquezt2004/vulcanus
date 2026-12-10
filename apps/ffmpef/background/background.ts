/** --background: a generated solid color or two-color gradient background clip (no input file).
 *
 *   ffmpef --background --duration 3 --width 1920 --height 1080 --color 0x101010
 *   ffmpef --background --duration 5 --width 1080 --height 1920 --gradient 0xff6a00:0x0057ff --angle 45
 *   ffmpef --background --duration 4 --width 1920 --height 1080 --transparent -o canvas.mov
 *
 * Pure background clips for title cards, placeholders and the like. Writes --out (default
 * background.mp4, or background.mov with --transparent, which keeps the alpha channel).
 */
import { CliError, runFfmpeg, type Options, type Script } from "../src/shared";

/** Validate a 0xRRGGBB / #RRGGBB / RRGGBB color and normalize it for lavfi. */
function color(value: string | undefined, flag: string): string {
  if (value === undefined) throw new CliError(`--${flag} needs a value`);
  const match = /^(?:0x|#)?([0-9a-fA-F]{6})$/.exec(value.trim());
  if (!match) throw new CliError(`--${flag} needs a hex color like 0x101010, got ${JSON.stringify(value)}`);
  return `0x${match[1]!.toLowerCase()}`;
}

/** An even pixel dimension between 2 and 7680 (H.264 yuv420p needs even sizes). */
function dimension(name: string, options: Options, fallback: number): number {
  const value = options.number(name, fallback);
  if (!Number.isInteger(value) || value < 2 || value > 7680 || value % 2 !== 0) {
    throw new CliError(`--${name} must be an even integer between 2 and 7680, got ${value}`);
  }
  return value;
}

export const background: Script = {
  name: "background",
  input: false,
  description: "Generate a solid color or two-color gradient background clip (title cards, placeholders).",
  usage: "--duration <seconds> (default 5); --width/--height (default 1920x1080); --fps (default 30); --color 0xRRGGBB; --gradient 0xRRGGBB:0xRRGGBB with --angle <degrees> (default 90, top to bottom); --transparent writes an alpha .mov; black when no color is given",
  async run(_input: string, options: Options): Promise<string> {
    const duration = options.range("duration", options.number("duration", 5), 0.01, 3600);
    const width = dimension("width", options, 1920);
    const height = dimension("height", options, 1080);
    const fps = options.range("fps", options.number("fps", 30), 1, 240);
    const transparent = options.has("transparent");
    const gradient = options.optional("gradient");
    const solid = options.optional("color");
    if (!transparent && gradient !== undefined && solid !== undefined) {
      throw new CliError("--color and --gradient are mutually exclusive");
    }

    let source: string;
    if (transparent) {
      // format=argb keeps the zero alpha through to the encoder (the color source drops it otherwise).
      source = `color=c=black@0:s=${width}x${height}:d=${duration}:r=${fps},format=argb`;
    } else if (gradient !== undefined) {
      const parts = gradient.split(":");
      if (parts.length !== 2) {
        throw new CliError(`--gradient needs two colors separated by a colon, like 0xff6a00:0x0057ff`);
      }
      const angle = options.range("angle", options.number("angle", 90), -360, 360);
      // The gradient line from the angle, through the frame center. The gradients source rejects
      // negative coordinates, so the line stops at the frame border along the angle direction.
      const rad = (angle * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const tx = cos !== 0 ? width / 2 / Math.abs(cos) : Number.POSITIVE_INFINITY;
      const ty = sin !== 0 ? height / 2 / Math.abs(sin) : Number.POSITIVE_INFINITY;
      const t = Math.min(tx, ty);
      const x0 = Math.round(width / 2 - t * cos);
      const y0 = Math.round(height / 2 - t * sin);
      const x1 = Math.round(width / 2 + t * cos);
      const y1 = Math.round(height / 2 + t * sin);
      source = `gradients=s=${width}x${height}:d=${duration}:r=${fps}:c0=${color(parts[0], "gradient")}:c1=${color(parts[1], "gradient")}:x0=${x0}:y0=${y0}:x1=${x1}:y1=${y1}`;
    } else {
      source = `color=c=${color(solid ?? "0x000000", "color")}:s=${width}x${height}:d=${duration}:r=${fps}`;
    }

    const output = options.optional("out") ?? options.optional("o") ?? `background.${transparent ? "mov" : "mp4"}`;
    const args = ["-f", "lavfi", "-i", source];
    if (transparent) {
      // QuickTime Animation (RLE) keeps the alpha channel; H.264 in mp4 cannot.
      args.push("-c:v", "qtrle", "-pix_fmt", "argb");
    } else {
      args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart");
    }
    args.push(output);
    await runFfmpeg(args);
    return output;
  },
};