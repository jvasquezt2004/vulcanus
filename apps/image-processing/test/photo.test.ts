/** Reading photos: rotation, transparency, colour profiles, bit depths, BMP; writing PNGs with a profile. */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import sharp from "sharp";
import { decodeBmp } from "../src/bmp.ts";
import { encodePng, loadPhoto } from "../src/photo.ts";
import { handBmp, handPng, tempDir } from "./support.ts";

describe("loadPhoto", () => {
  test("applies the EXIF rotation and copies no metadata", async () => {
    const dir = tempDir();
    const file = path.join(dir, "rotated.jpg");
    await sharp({ create: { width: 4, height: 2, channels: 3, background: { r: 128, g: 128, b: 128 } } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toFile(file);
    const photo = await loadPhoto(file);
    expect([photo.rgb.width, photo.rgb.height]).toEqual([2, 4]);
    const out = path.join(dir, "out.png");
    fs.writeFileSync(out, await encodePng(new Uint8Array(2 * 4 * 4).fill(200), 2, 4, 4, photo.icc));
    const meta = await sharp(out).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });

  test("keeps transparency, the stored colours and an RGB profile", async () => {
    const dir = tempDir();
    const file = path.join(dir, "p3.png");
    await sharp(Buffer.from([200, 50, 50, 40]), { raw: { width: 1, height: 1, channels: 4 } }).withIccProfile("p3", { attach: true }).png().toFile(file);
    const icc = (await sharp(file).metadata()).icc!;
    const stored = [...(await sharp(file).keepIccProfile().raw().toBuffer())];
    const shown = [...(await sharp(file).raw().toBuffer())];
    const photo = await loadPhoto(file);
    expect([...photo.rgb.data]).toEqual(stored.slice(0, 3));
    expect([...photo.alpha!]).toEqual([40]);
    expect(Buffer.from(photo.icc!).equals(icc)).toBe(true);
    // Saved with the same profile, the result shows the same colour as the input.
    const out = path.join(dir, "out.png");
    fs.writeFileSync(out, await encodePng(new Uint8Array([...photo.rgb.data, 255]), 1, 1, 4, photo.icc));
    expect(Buffer.from((await sharp(out).metadata()).icc!).equals(icc)).toBe(true);
    expect([...(await sharp(out).raw().toBuffer())].slice(0, 3)).toEqual(shown.slice(0, 3));
  });

  test("reads palette transparency", async () => {
    const file = path.join(tempDir(), "pal.png");
    fs.writeFileSync(file, handPng({ width: 2, height: 1, colorType: 3, depth: 8, rows: [new Uint8Array([0, 1])], palette: new Uint8Array([9, 9, 9, 200, 0, 0]), trns: new Uint8Array([0]) }));
    const photo = await loadPhoto(file);
    expect([...photo.alpha!]).toEqual([0, 255]);
  });

  test("a profile for another colour space is not carried over", async () => {
    const file = path.join(tempDir(), "cmyk.jpg");
    await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 10, g: 120, b: 200 } } }).withIccProfile("cmyk", { attach: true }).jpeg().toFile(file);
    expect((await sharp(file).metadata()).space).toBe("cmyk");
    const photo = await loadPhoto(file);
    expect(photo.icc).toBeNull();
    expect(photo.rgb.data.length).toBe(2 * 2 * 3);
  });

  test("16-bit grey is scaled, not clipped, and its tRNS value stays transparent", async () => {
    const dir = tempDir();
    const deep = (values: number[]) => new Uint8Array(values.flatMap((v) => [v >> 8, v & 255]));
    const plain = path.join(dir, "deep.png");
    fs.writeFileSync(plain, handPng({ width: 3, height: 1, colorType: 0, depth: 16, rows: [deep([0, 32896, 65535])] }));
    const photo = await loadPhoto(plain);
    expect([0, 1, 2].map((x) => photo.rgb.data[x * 3])).toEqual([0, 128, 255]);

    const keyed = path.join(dir, "keyed.png");
    fs.writeFileSync(keyed, handPng({ width: 3, height: 1, colorType: 0, depth: 16, rows: [deep([1000, 1001, 60000])], trns: deep([1000]) }));
    const transparent = await loadPhoto(keyed);
    expect([...transparent.alpha!]).toEqual([0, 255, 255]);
  });

  test("broken and unknown files are errors that name the file", async () => {
    const dir = tempDir();
    const broken = path.join(dir, "broken.jpg");
    fs.writeFileSync(broken, "not a photo");
    await expect(loadPhoto(broken)).rejects.toThrow("broken.jpg is not an image this tool can read");
  });
});

describe("BMP", () => {
  const colours = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [10, 20, 30, 255], [1, 2, 3, 255], [200, 100, 50, 255]];

  test("24-bit, bottom-up rows with padding", () => {
    const image = decodeBmp(handBmp(3, 2, colours));
    expect([image.width, image.height, image.hasAlpha]).toEqual([3, 2, false]);
    expect([...image.data.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
    expect([...image.data.subarray(20, 24)]).toEqual([200, 100, 50, 255]);
  });

  test("32-bit with an alpha mask keeps transparency", async () => {
    const file = path.join(tempDir(), "alpha.bmp");
    fs.writeFileSync(file, handBmp(2, 1, [[1, 2, 3, 0], [4, 5, 6, 255]], 32, true));
    const photo = await loadPhoto(file);
    expect([...photo.alpha!]).toEqual([0, 255]);
    expect([...photo.rgb.data]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  test("compressed and cut-short files are refused", () => {
    const rle = handBmp(2, 2, colours.slice(0, 4));
    new DataView(rle.buffer).setUint32(30, 1, true);
    expect(() => decodeBmp(rle)).toThrow("compressed");
    expect(() => decodeBmp(handBmp(3, 2, colours).subarray(0, 60))).toThrow("cut short");
  });
});
