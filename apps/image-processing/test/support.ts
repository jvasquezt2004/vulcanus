import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { deflateSync } from "node:zlib";
import sharp from "sharp";

export function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "image-processing-"));
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typed = new Uint8Array(4 + data.length);
  typed.set(new TextEncoder().encode(type), 0);
  typed.set(data, 4);
  const out = new Uint8Array(8 + data.length + 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(typed, 4);
  view.setUint32(4 + typed.length, Bun.hash.crc32(typed));
  return out;
}

/** A PNG written by hand, for what sharp cannot write: 16-bit grey with tRNS, palettes with tRNS. */
export function handPng(opts: { width: number; height: number; colorType: 0 | 3; depth: 8 | 16; rows: Uint8Array[]; trns?: Uint8Array; palette?: Uint8Array }): Uint8Array {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, opts.width);
  v.setUint32(4, opts.height);
  ihdr[8] = opts.depth;
  ihdr[9] = opts.colorType;
  const raw = new Uint8Array(opts.rows.reduce((n, r) => n + r.length + 1, 0));
  let at = 0;
  for (const row of opts.rows) {
    raw[at++] = 0;
    raw.set(row, at);
    at += row.length;
  }
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr)];
  if (opts.palette) parts.push(chunk("PLTE", opts.palette));
  if (opts.trns) parts.push(chunk("tRNS", opts.trns));
  parts.push(chunk("IDAT", new Uint8Array(deflateSync(raw))), chunk("IEND", new Uint8Array()));
  return new Uint8Array(Buffer.concat(parts));
}

/** A 24-bit or 32-bit BMP, bottom-up, written by hand. */
export function handBmp(width: number, height: number, rgba: number[][], bits: 24 | 32 = 24, v5Alpha = false): Uint8Array {
  const header = v5Alpha ? 124 : 40;
  const stride = Math.ceil((width * bits) / 32) * 4;
  const offset = 14 + header;
  const out = new Uint8Array(offset + stride * height);
  const view = new DataView(out.buffer);
  out[0] = 0x42;
  out[1] = 0x4d;
  view.setUint32(2, out.length, true);
  view.setUint32(10, offset, true);
  view.setUint32(14, header, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, bits, true);
  view.setUint32(30, v5Alpha ? 3 : 0, true);
  if (v5Alpha) {
    view.setUint32(54, 0x00ff0000, true);
    view.setUint32(58, 0x0000ff00, true);
    view.setUint32(62, 0x000000ff, true);
    view.setUint32(66, 0xff000000, true);
  }
  for (let y = 0; y < height; y++) {
    const row = offset + (height - 1 - y) * stride;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = rgba[y * width + x]!;
      const p = row + (x * bits) / 8;
      out[p] = b!;
      out[p + 1] = g!;
      out[p + 2] = r!;
      if (bits === 32) out[p + 3] = a ?? 255;
    }
  }
  return out;
}

/** A red disc on a plain background: an unambiguous subject, so the matte has a known right answer. */
export async function discScene(file: string): Promise<void> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="rgb(175,185,180)"/><ellipse cx="320" cy="240" rx="140" ry="140" fill="rgb(215,45,30)"/></svg>`;
  await sharp(Buffer.from(svg)).jpeg({ quality: 95 }).toFile(file);
}

export async function pixels(file: string): Promise<{ data: Buffer; width: number; height: number; channels: number }> {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}
