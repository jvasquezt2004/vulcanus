/** Reading photos and writing PNG results. */
import * as fs from "node:fs";
import { deflateSync } from "node:zlib";
import sharp, { type Metadata, type OutputInfo, type Sharp } from "sharp";
import { decodeBmp, isBmp } from "./bmp.ts";
import type { Rgb } from "./models/eraser.ts";

export interface Photo {
  rgb: Rgb; // upright, 8-bit
  alpha: Uint8Array | null; // the transparency the file already had
  icc: Uint8Array | null; // an RGB colour profile, so wide-gamut photos keep their colours in the output
}

export const FORMATS = "JPEG, PNG, WebP, GIF (first frame), BMP or TIFF";

/** Decode a photo and apply its EXIF rotation. Animated files give their first frame. Nothing else is kept. */
export async function loadPhoto(file: string): Promise<Photo> {
  const bytes = new Uint8Array(fs.readFileSync(file));
  let source: Sharp;
  let icc: Uint8Array | null = null;
  let hasAlpha: boolean;
  if (isBmp(bytes)) {
    const bmp = decodeBmp(bytes);
    source = sharp(bmp.data, { raw: { width: bmp.width, height: bmp.height, channels: 4 } });
    hasAlpha = bmp.hasAlpha;
  } else {
    source = sharp(bytes, { failOn: "error" });
    let meta: Metadata;
    try {
      meta = await source.metadata();
    } catch {
      throw new Error(`${file} is not an image this tool can read (${FORMATS})`);
    }
    hasAlpha = Boolean(meta.hasAlpha);
    // A profile for another colour space (CMYK, grey) would be wrong on the RGB pixels that are saved.
    if (meta.icc && Buffer.from(meta.icc.subarray(16, 20)).toString("latin1") === "RGB ") icc = new Uint8Array(meta.icc);
  }
  let decoded: { data: Buffer; info: OutputInfo };
  try {
    // With an RGB profile, the stored values (not converted to sRGB): the profile is attached to the result again, so
    // wide-gamut colours survive. Anything else (CMYK, grey, untagged) is converted to sRGB.
    const upright = source.rotate();
    if (icc) upright.keepIccProfile();
    else upright.toColourspace("srgb");
    decoded = await upright.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  } catch (error) {
    throw new Error(`${file} could not be decoded: ${error instanceof Error ? error.message : String(error)}`);
  }
  const { width, height } = decoded.info;
  const pixels = width * height;
  const rgb = new Uint8Array(pixels * 3);
  const alpha = hasAlpha ? new Uint8Array(pixels) : null;
  for (let i = 0; i < pixels; i++) {
    rgb[i * 3] = decoded.data[i * 4]!;
    rgb[i * 3 + 1] = decoded.data[i * 4 + 1]!;
    rgb[i * 3 + 2] = decoded.data[i * 4 + 2]!;
    if (alpha) alpha[i] = decoded.data[i * 4 + 3]!;
  }
  return { rgb: { data: rgb, width, height }, alpha, icc };
}

/** PNG bytes for raw pixels (1 channel = grey, 4 = RGBA), with an RGB profile when given. */
export async function encodePng(data: Uint8Array, width: number, height: number, channels: 1 | 4, icc: Uint8Array | null = null): Promise<Uint8Array> {
  const image = sharp(data, { raw: { width, height, channels } });
  if (channels === 1) image.toColourspace("b-w"); // a grey PNG, not three equal channels
  const png = new Uint8Array(await image.png().toBuffer());
  return icc ? withIccProfile(png, icc) : png;
}

/** The PNG with an iCCP chunk right after IHDR (sharp would convert the pixels to attach a profile). */
export function withIccProfile(png: Uint8Array, icc: Uint8Array): Uint8Array {
  const ihdrEnd = 8 + 8 + 13 + 4;
  const name = new TextEncoder().encode("ICC Profile");
  const body = new Uint8Array(name.length + 2 + 0);
  body.set(name, 0); // then a NUL separator and compression method 0
  const compressed = new Uint8Array(deflateSync(icc));
  const payload = new Uint8Array(body.length + compressed.length);
  payload.set(body, 0);
  payload.set(compressed, body.length);
  const typed = new Uint8Array(4 + payload.length);
  typed.set(new TextEncoder().encode("iCCP"), 0);
  typed.set(payload, 4);
  const chunk = new Uint8Array(4 + typed.length + 4);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, payload.length);
  chunk.set(typed, 4);
  view.setUint32(4 + typed.length, Bun.hash.crc32(typed));
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, ihdrEnd), 0);
  out.set(chunk, ihdrEnd);
  out.set(png.subarray(ihdrEnd), ihdrEnd + chunk.length);
  return out;
}
