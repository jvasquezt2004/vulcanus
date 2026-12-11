/** remove_background: cut the main subject out of a photo into a transparent PNG, optionally with its alpha mask. */
import * as fs from "node:fs";
import * as path from "node:path";
import * as z from "zod";
import type { CliTool } from "vulcanus-kit";
import { FileExistsError, defaultOutput, sameFile, saveFile, spelling, taken, type MoveOps } from "../files.ts";
import { loadEraser, type Matting } from "../models/eraser.ts";
import { FORMATS, encodePng, loadPhoto } from "../photo.ts";

const png = (field: string) =>
  z
    .string()
    .min(1)
    .refine((p) => p.toLowerCase().endsWith(".png"), { message: `${field} must end in .png` });

export const argsSchema = z.strictObject({
  image_file: z.string().min(1).describe(`The input photo: ${FORMATS}. HEIC is not supported. A relative path is taken from the working folder.`),
  output_file: png("output_file")
    .optional()
    .describe("Where to save the transparent PNG. Default: <name>_cutout.png next to the input, numbered if that name is taken."),
  mask_file: png("mask_file").optional().describe("Also save the alpha matte here, as a grayscale PNG."),
  overwrite: z
    .boolean()
    .default(false)
    .describe("Replace output_file or mask_file if they already exist. The input photo and files under default names are never replaced."),
});

export const resultSchema = z.object({
  output_file: z.string().describe("The saved RGBA PNG with a transparent background."),
  mask_file: z.string().nullable().describe("The saved alpha matte, or null when not requested."),
  width: z.number().int().describe("Width of the upright photo in pixels."),
  height: z.number().int().describe("Height of the upright photo in pixels."),
  foreground_fraction: z
    .number()
    .describe("Share of pixels kept (more than half opaque), 0 to 1. Close to 0 or 1 usually means no clear subject was found: look at the result before using it."),
});

type Args = z.infer<typeof argsSchema>;
type Result = z.infer<typeof resultSchema>;

export const DESCRIPTION =
  "Remove the background from a photo: cut out the main subject (a product, person, animal or object) and save it as a " +
  "transparent PNG, optionally with its alpha mask. Best on product photos and portraits with one clear subject; weaker on " +
  "busy scenes, hair, thin or transparent things, and it cannot pick one particular object among several. The model " +
  "(Eraser) is licensed for non-commercial use only (CC BY-NC 4.0).";

export interface Dependencies {
  loadMatting(): Promise<Matting>;
  moves?: MoveOps;
  /** Called after the model ran, before saving (tests use it to take a name in the meantime). */
  beforeSave?(): void;
}

export function makeRemoveBackground(deps: Dependencies): CliTool<Args, Result> {
  let matting: Promise<Matting> | null = null;
  return {
    name: "remove_background",
    description: DESCRIPTION,
    argsSchema,
    resultSchema,
    async run(raw) {
      const args = argsSchema.parse(raw);
      const image = path.resolve(args.image_file);
      const named = { output_file: args.output_file ? path.resolve(args.output_file) : null, mask_file: args.mask_file ? path.resolve(args.mask_file) : null };
      if (!fs.existsSync(image) || !fs.statSync(image).isFile()) throw new Error(`image_file: no file at ${image}`);
      for (const [field, p] of Object.entries(named)) {
        if (p === null) continue;
        if (sameFile(p, image)) throw new Error(`${field}: it is the input photo, which is never replaced`);
        if (fs.existsSync(p) && fs.statSync(p).isDirectory()) throw new Error(`${field}: ${p} is a folder`);
        if (!args.overwrite && taken(p)) throw new Error(`${field}: ${p} already exists; choose another path or set overwrite`);
      }
      const mask = named.mask_file;
      let output = named.output_file ?? defaultOutput(image, "cutout", mask);
      // Ignoring case and Unicode form is too strict on some systems and right on others; names that close are a mistake anyway.
      if (mask && (sameFile(mask, output) || spelling(mask) === spelling(output))) throw new Error("mask_file: it must differ from output_file");

      const photo = await loadPhoto(image);
      matting ??= deps.loadMatting();
      const matte = await (await matting).matte(photo.rgb);
      if (photo.alpha) {
        // Pixels that were already transparent stay so: their hidden colours must not reappear.
        for (let i = 0; i < matte.length; i++) matte[i] = Math.round((matte[i]! * photo.alpha[i]!) / 255);
      }
      const { width, height } = photo.rgb;
      const rgba = new Uint8Array(width * height * 4);
      let kept = 0;
      for (let i = 0; i < width * height; i++) {
        rgba[i * 4] = photo.rgb.data[i * 3]!;
        rgba[i * 4 + 1] = photo.rgb.data[i * 3 + 1]!;
        rgba[i * 4 + 2] = photo.rgb.data[i * 3 + 2]!;
        rgba[i * 4 + 3] = matte[i]!;
        if (matte[i]! > 127) kept++;
      }
      const cutout = await encodePng(rgba, width, height, 4, photo.icc);
      deps.beforeSave?.();

      // `overwrite` is about paths the caller named. A default name was free when it was chosen, but the model takes a
      // while and another run may have created it since: never replace it, take the next number.
      for (;;) {
        try {
          saveFile(cutout, output, args.overwrite && named.output_file !== null, deps.moves);
          break;
        } catch (error) {
          if (!(error instanceof FileExistsError)) throw error;
          if (named.output_file !== null) throw new Error(`output_file: ${output} already exists; choose another path or set overwrite`);
          output = defaultOutput(image, "cutout", mask);
        }
      }
      if (mask) {
        try {
          saveFile(await encodePng(matte, width, height, 1), mask, args.overwrite, deps.moves);
        } catch (error) {
          if (error instanceof FileExistsError) throw new Error(`mask_file: ${mask} already exists; choose another path or set overwrite`);
          throw error;
        }
      }
      return { output_file: output, mask_file: mask, width, height, foreground_fraction: Math.round((kept / (width * height)) * 10000) / 10000 };
    },
  };
}

export const removeBackground = makeRemoveBackground({ loadMatting: loadEraser });
