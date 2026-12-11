/** The real model. The first run downloads about 16 MB into the Hugging Face cache. */
import { expect, test } from "bun:test";
import * as path from "node:path";
import { SIZE, loadEraser, toInput, toMask } from "../src/models/eraser.ts";
import { loadPhoto } from "../src/photo.ts";
import { discScene, tempDir } from "./support.ts";

test("the input is channels first, in [0, 1]", async () => {
  const data = new Uint8Array(40 * 10 * 3);
  for (let i = 0; i < 400; i++) data.set([255, 0, 51], i * 3);
  const input = await toInput({ data, width: 40, height: 10 });
  const plane = SIZE * SIZE;
  expect(input.length).toBe(3 * plane);
  expect([input[0], input[plane], input[2 * plane]].map((v) => Math.round(v! * 100) / 100)).toEqual([1, 0, 0.2]);
});

test("the mask rejects wrong shapes and values that are not numbers", () => {
  expect(() => toMask(new Float32Array(64), [1, 1, 8, 8])).toThrow("shape");
  expect(() => toMask(new Float32Array(SIZE * SIZE).fill(NaN), [1, 1, SIZE, SIZE])).toThrow("not numbers");
});

test("removes the background around a clear subject", async () => {
  const file = path.join(tempDir(), "disc.jpg");
  await discScene(file);
  const photo = await loadPhoto(file);
  const eraser = await loadEraser();
  const mask = await eraser.matte(photo.rgb);
  expect(mask.length).toBe(640 * 480);
  expect(mask[240 * 640 + 320]).toBeGreaterThan(200);
  for (const [x, y] of [[10, 10], [629, 10], [10, 469], [629, 469]]) expect(mask[y! * 640 + x!]).toBeLessThan(40);
  // The same session gives the same answer again.
  expect(Buffer.from(await eraser.matte(photo.rgb)).equals(Buffer.from(mask))).toBe(true);
}, 120_000);
