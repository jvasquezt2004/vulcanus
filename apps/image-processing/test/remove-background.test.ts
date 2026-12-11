/** The tool's rules about files, with a stand-in for the model. */
import { beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import sharp from "sharp";
import type { Matting } from "../src/models/eraser.ts";
import { argsSchema, makeRemoveBackground, type Dependencies } from "../src/tools/remove-background.ts";
import { pixels, tempDir } from "./support.ts";

/** Keeps the left half of any photo. */
const leftHalf: Matting = {
  async matte(photo) {
    const mask = new Uint8Array(photo.width * photo.height);
    for (let y = 0; y < photo.height; y++) mask.fill(255, y * photo.width, y * photo.width + Math.floor(photo.width / 2));
    return mask;
  },
};

const tool = (extra: Partial<Dependencies> = {}) => makeRemoveBackground({ loadMatting: async () => leftHalf, ...extra });
const run = (args: Record<string, unknown>, extra: Partial<Dependencies> = {}) => tool(extra).run(argsSchema.parse(args));

let dir: string;
let photo: string;
beforeEach(async () => {
  dir = tempDir();
  photo = path.join(dir, "my.photo.jpg");
  await sharp({ create: { width: 8, height: 4, channels: 3, background: { r: 200, g: 10, b: 10 } } }).jpeg().toFile(photo);
});

describe("remove_background", () => {
  test("saves a cutout and a mask", async () => {
    const mask = path.join(dir, "mask.png");
    const result = await run({ image_file: photo, mask_file: mask });
    expect(result).toEqual({ output_file: path.join(dir, "my.photo_cutout.png"), mask_file: mask, width: 8, height: 4, foreground_fraction: 0.5 });
    const cutout = await pixels(result.output_file);
    expect([cutout.width, cutout.height, cutout.channels]).toEqual([8, 4, 4]);
    expect(cutout.data[3]).toBe(255); // left: kept
    expect(cutout.data[7 * 4 + 3]).toBe(0); // right: removed
    expect(fs.readFileSync(mask)[25]).toBe(0); // PNG colour type 0: greyscale
    const matte = await sharp(mask).extractChannel(0).raw().toBuffer();
    expect([matte[0], matte[7]]).toEqual([255, 0]);
  });

  test("a relative path is taken from the working folder", async () => {
    const before = process.cwd();
    process.chdir(dir);
    try {
      const result = await run({ image_file: "my.photo.jpg", output_file: "out/cut.png" });
      expect(fs.realpathSync(result.output_file)).toBe(fs.realpathSync(path.join(dir, "out/cut.png")));
    } finally {
      process.chdir(before);
    }
  });

  test("the default name never replaces a file", async () => {
    fs.writeFileSync(path.join(dir, "my.photo_cutout.png"), "keep");
    const result = await run({ image_file: photo });
    expect(result.output_file).toBe(path.join(dir, "my.photo_cutout_2.png"));
    expect(fs.readFileSync(path.join(dir, "my.photo_cutout.png"), "utf8")).toBe("keep");
  });

  test("existing transparency is kept", async () => {
    const png = path.join(dir, "see-through.png");
    const rgba = new Uint8Array(8 * 4 * 4);
    for (let i = 0; i < 32; i++) rgba.set([1, 2, 3, i % 8 === 0 ? 0 : 255], i * 4);
    await sharp(rgba, { raw: { width: 8, height: 4, channels: 4 } }).png().toFile(png);
    const result = await run({ image_file: png });
    const cutout = await pixels(result.output_file);
    expect(cutout.data[3]).toBe(0); // transparent in the input, though the stand-in keeps the left half
    expect(cutout.data[4 + 3]).toBe(255);
  });

  test("malformed arguments are rejected by the schema", () => {
    for (const args of [{}, { image_file: photo, output_file: path.join(dir, "out.jpg") }, { image_file: photo, mask_file: "m.webp" }, { image_file: photo, extra: 1 }, { image_file: 3 }]) {
      expect(argsSchema.safeParse(args).success).toBe(false);
    }
  });

  test("files are protected", async () => {
    const existing = path.join(dir, "exists.png");
    fs.writeFileSync(existing, "keep");
    await expect(run({ image_file: photo, output_file: existing })).rejects.toThrow("output_file: " + existing + " already exists");
    await expect(run({ image_file: photo, mask_file: existing })).rejects.toThrow("mask_file:");
    fs.mkdirSync(path.join(dir, "folder.png"));
    await expect(run({ image_file: photo, output_file: path.join(dir, "folder.png"), overwrite: true })).rejects.toThrow("is a folder");
    expect(fs.readFileSync(existing, "utf8")).toBe("keep");
    await run({ image_file: photo, output_file: existing, overwrite: true });
    expect(fs.readFileSync(existing).subarray(1, 4).toString()).toBe("PNG");
  });

  test("the input photo is never replaced, under any spelling", async () => {
    const png = path.join(dir, "in.png");
    await sharp({ create: { width: 2, height: 2, channels: 3, background: "#808080" } }).png().toFile(png);
    fs.symlinkSync(png, path.join(dir, "link.png"));
    fs.mkdirSync(path.join(dir, "sub"));
    const before = fs.readFileSync(png);
    for (const alias of [png, path.join(dir, "link.png"), path.join(dir, "sub", "..", "in.png")]) {
      await expect(run({ image_file: png, output_file: alias, overwrite: true })).rejects.toThrow("it is the input photo");
      await expect(run({ image_file: png, mask_file: alias, overwrite: true })).rejects.toThrow("it is the input photo");
    }
    expect(fs.readFileSync(png).equals(before)).toBe(true);
  });

  test("a missing input and a broken image are errors", async () => {
    await expect(run({ image_file: path.join(dir, "missing.jpg") })).rejects.toThrow("no file at");
    const broken = path.join(dir, "broken.png");
    fs.writeFileSync(broken, "nope");
    await expect(run({ image_file: broken })).rejects.toThrow("is not an image");
    expect(fs.readdirSync(dir).sort()).toEqual(["broken.png", "my.photo.jpg"]);
  });

  test("a mask spelled differently cannot replace the cutout", async () => {
    for (const [output, mask] of [["out.png", "OUT.png"], ["café.png", "café.png"], ["out.png", "./out.png"]]) {
      await expect(run({ image_file: photo, output_file: path.join(dir, output!), mask_file: path.join(dir, mask!) })).rejects.toThrow("must differ from output_file");
    }
    await expect(run({ image_file: photo, mask_file: path.join(dir, "MY.PHOTO_CUTOUT.png") })).resolves.toMatchObject({ output_file: path.join(dir, "my.photo_cutout_2.png") });
  });

  test("a default name taken while the model runs is not replaced", async () => {
    const taken = path.join(dir, "my.photo_cutout.png");
    const result = await run({ image_file: photo, overwrite: true }, { beforeSave: () => fs.writeFileSync(taken, "theirs") });
    expect(result.output_file).toBe(path.join(dir, "my.photo_cutout_2.png"));
    expect(fs.readFileSync(taken, "utf8")).toBe("theirs");
  });

  test("an explicit output taken while the model runs follows overwrite", async () => {
    const out = path.join(dir, "out.png");
    await expect(run({ image_file: photo, output_file: out }, { beforeSave: () => fs.writeFileSync(out, "theirs") })).rejects.toThrow("already exists");
    expect(fs.readFileSync(out, "utf8")).toBe("theirs");
    fs.rmSync(out);
    await run({ image_file: photo, output_file: out, overwrite: true }, { beforeSave: () => fs.writeFileSync(out, "theirs") });
    expect(fs.readFileSync(out).subarray(1, 4).toString()).toBe("PNG");
  });

  test("simultaneous runs each keep their own result", async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => run({ image_file: photo })));
    expect(new Set(results.map((r) => r.output_file)).size).toBe(4);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(".part"))).toEqual([]);
  });
});
