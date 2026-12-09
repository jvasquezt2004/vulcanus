/** Images in and out through sharp: upright RGB pixels for the models, crops written back to disk.
 *
 * Pixels are turned upright from the EXIF orientation first, so the boxes a model returns (fractions
 * of the image) line up with what a viewer shows. Very large photos are scaled down to MODEL_SIDE
 * before they reach a model: the models resize far below that anyway, and fractions do not change.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import sharp from "sharp";

export const MODEL_SIDE = 3072;

export interface Pixels {
  data: Uint8Array;
  width: number;
  height: number;
}

function requireFile(file: string): void {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`no image file at ${file}`);
}

export async function loadPixels(file: string): Promise<Pixels> {
  requireFile(file);
  const { data, info } = await sharp(file)
    .rotate()
    .resize({ width: MODEL_SIDE, height: MODEL_SIDE, fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
}

/** Width and height of the upright image, in pixels. */
export async function uprightSize(file: string): Promise<{ width: number; height: number }> {
  requireFile(file);
  const meta = await sharp(file).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  // EXIF orientations 5-8 turn the picture a quarter: width and height swap.
  return (meta.orientation ?? 1) >= 5 ? { width: height, height: width } : { width, height };
}

/** Write the upright image cut to `box` (pixels, right and bottom exclusive). The format follows the extension. */
export async function saveCrop(file: string, box: { x0: number; y0: number; x1: number; y1: number }, out: string): Promise<void> {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await sharp(file)
    .rotate()
    .extract({ left: box.x0, top: box.y0, width: Math.max(1, box.x1 - box.x0), height: Math.max(1, box.y1 - box.y0) })
    .toFile(out);
}
