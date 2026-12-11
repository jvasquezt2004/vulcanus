/** Eraser: RGB photo in, alpha matte out (3.9 M parameters). The weights are CC BY-NC 4.0 (non-commercial).
 *
 * The network takes `[1, 3, 512, 512]` float32 RGB in [0, 1] (ImageNet normalization is inside it) and returns
 * `[1, 1, 512, 512]` alpha in [0, 1]. It runs on ONNX Runtime on the CPU.
 */
import sharp from "sharp";
import { hubFile, type HubFile } from "./hub.ts";

export const SIZE = 512;

export const WEIGHTS: HubFile = {
  repo: "JvasquezT/eraser",
  revision: "c6b517a9649ba557f7ac83c22d3fbf36e47a68f5",
  file: "onnx/model.onnx",
  sha256: "20dd09593bdeb8e22382fc154361d37611069944010a7009bd2a1493f07fa9e8",
};

/** Upright 8-bit RGB pixels, row by row. */
export interface Rgb {
  data: Uint8Array;
  width: number;
  height: number;
}

/** The whole photo squeezed to 512x512 (no letterboxing), channels first, in [0, 1]. */
export async function toInput(photo: Rgb): Promise<Float32Array> {
  const small = await sharp(photo.data, { raw: { width: photo.width, height: photo.height, channels: 3 } })
    .resize(SIZE, SIZE, { fit: "fill", kernel: "linear" })
    .raw()
    .toBuffer();
  const plane = SIZE * SIZE;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    input[i] = small[i * 3]! / 255;
    input[plane + i] = small[i * 3 + 1]! / 255;
    input[2 * plane + i] = small[i * 3 + 2]! / 255;
  }
  return input;
}

/** The network's output as 8-bit alpha, after checking its shape and values. */
export function toMask(alpha: Float32Array, dims: readonly number[]): Uint8Array {
  if (dims.join(",") !== `1,1,${SIZE},${SIZE}`) {
    throw new Error(`the model returned shape [${dims.join(", ")}] instead of [1, 1, ${SIZE}, ${SIZE}]`);
  }
  const mask = new Uint8Array(SIZE * SIZE);
  for (let i = 0; i < mask.length; i++) {
    const value = alpha[i]!;
    if (!Number.isFinite(value)) throw new Error("the model returned values that are not numbers");
    mask[i] = Math.round(Math.min(1, Math.max(0, value)) * 255);
  }
  return mask;
}

export interface Matting {
  /** The alpha matte of `photo` at the photo's own size: 255 keeps a pixel, 0 removes it. */
  matte(photo: Rgb): Promise<Uint8Array>;
}

export async function loadEraser(): Promise<Matting> {
  const weights = await hubFile(WEIGHTS);
  const ort = await import("onnxruntime-node");
  const session = await ort.InferenceSession.create(weights, { executionProviders: ["cpu"], enableMemPattern: false });
  return {
    async matte(photo) {
      const input = new ort.Tensor("float32", await toInput(photo), [1, 3, SIZE, SIZE]);
      const output = (await session.run({ image: input })).alpha!;
      const mask = toMask(output.data as Float32Array, output.dims);
      return new Uint8Array(
        await sharp(mask, { raw: { width: SIZE, height: SIZE, channels: 1 } })
          .resize(photo.width, photo.height, { fit: "fill", kernel: "linear" })
          .extractChannel(0)
          .raw()
          .toBuffer(),
      );
    },
  };
}
