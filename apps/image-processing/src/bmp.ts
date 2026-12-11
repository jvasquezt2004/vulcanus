/** A small BMP reader (sharp has none): uncompressed 1/4/8-bit palette, 16, 24 and 32-bit, and BI_BITFIELDS. */

export interface RawImage {
  data: Uint8Array; // RGBA, row by row, top first
  width: number;
  height: number;
  hasAlpha: boolean;
}

export function isBmp(head: Uint8Array): boolean {
  return head.length >= 2 && head[0] === 0x42 && head[1] === 0x4d;
}

function maskReader(mask: number): (pixel: number) => number {
  if (!mask) return () => 255;
  let shift = 0;
  while (!((mask >>> shift) & 1)) shift++;
  const max = mask >>> shift;
  return (pixel) => Math.round((((pixel & mask) >>> shift) * 255) / max);
}

export function decodeBmp(bytes: Uint8Array): RawImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fail = (why: string): never => {
    throw new Error(`this BMP file cannot be read: ${why}`);
  };
  if (bytes.length < 26 || !isBmp(bytes)) fail("it is not a BMP file");
  const dataOffset = view.getUint32(10, true);
  const headerSize = view.getUint32(14, true);
  if (headerSize < 40) fail("OS/2 bitmaps are not supported");
  const width = view.getInt32(18, true);
  const rawHeight = view.getInt32(22, true);
  const bits = view.getUint16(28, true);
  const compression = view.getUint32(30, true);
  const height = Math.abs(rawHeight);
  const topDown = rawHeight < 0;
  if (width <= 0 || height === 0 || width * height > 200_000_000) fail(`unusual size ${width}x${height}`);
  if (compression !== 0 && compression !== 3 && compression !== 6) fail("compressed (RLE, JPEG or PNG) bitmaps are not supported");

  let masks = { r: 0, g: 0, b: 0, a: 0 };
  if (compression === 3 || compression === 6) {
    // The masks follow the 40-byte header (V1 with BI_BITFIELDS) or sit inside a V4/V5 header.
    const at = 14 + 40;
    masks = { r: view.getUint32(at, true), g: view.getUint32(at + 4, true), b: view.getUint32(at + 8, true), a: 0 };
    if (headerSize >= 56 || compression === 6) masks.a = view.getUint32(at + 12, true);
  } else if (bits === 16) {
    masks = { r: 0x7c00, g: 0x03e0, b: 0x001f, a: 0 };
  } else if (bits === 32) {
    masks = { r: 0xff0000, g: 0xff00, b: 0xff, a: 0 };
    if (headerSize >= 108) masks.a = view.getUint32(14 + 52, true); // a V4/V5 header may name an alpha channel
  }

  let palette: Uint8Array | null = null;
  if (bits <= 8) {
    if (![1, 4, 8].includes(bits)) fail(`${bits}-bit pixels are not supported`);
    const used = view.getUint32(46, true) || 1 << bits;
    palette = bytes.subarray(14 + headerSize, 14 + headerSize + used * 4);
  } else if (![16, 24, 32].includes(bits)) {
    fail(`${bits}-bit pixels are not supported`);
  }

  const stride = Math.ceil((width * bits) / 32) * 4;
  if (dataOffset + stride * height > bytes.length) fail("the file is cut short");
  const out = new Uint8Array(width * height * 4);
  const red = maskReader(masks.r), green = maskReader(masks.g), blue = maskReader(masks.b), alpha = maskReader(masks.a);
  let anyAlpha = false;
  for (let y = 0; y < height; y++) {
    const row = dataOffset + (topDown ? y : height - 1 - y) * stride;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (palette) {
        const index = (bytes[row + ((x * bits) >> 3)]! >> (8 - bits - ((x * bits) & 7))) & ((1 << bits) - 1);
        if (index * 4 + 2 >= palette.length) fail("a pixel names a colour the palette does not have");
        out[o] = palette[index * 4 + 2]!;
        out[o + 1] = palette[index * 4 + 1]!;
        out[o + 2] = palette[index * 4]!;
        out[o + 3] = 255;
      } else if (bits === 24) {
        const p = row + x * 3;
        out[o] = bytes[p + 2]!;
        out[o + 1] = bytes[p + 1]!;
        out[o + 2] = bytes[p]!;
        out[o + 3] = 255;
      } else {
        const pixel = bits === 16 ? view.getUint16(row + x * 2, true) : view.getUint32(row + x * 4, true);
        out[o] = red(pixel);
        out[o + 1] = green(pixel);
        out[o + 2] = blue(pixel);
        out[o + 3] = masks.a ? alpha(pixel) : 255;
        if (out[o + 3]! < 255) anyAlpha = true;
      }
    }
  }
  return { data: out, width, height, hasAlpha: anyAlpha };
}
