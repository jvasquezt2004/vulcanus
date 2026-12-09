/** Every model a worker can host, by name. Imports are lazy inside each module's `load`. */
import { align, clear, ear, uhm, voz, who } from "./audio-models.ts";
import { eye, moderator } from "./image-models.ts";
import { emo, gist, redact, toxic } from "./text-models.ts";
import type { ModelModule } from "./types.ts";

export const MODELS = { voz, ear, align, who, uhm, clear, emo, gist, toxic, redact, eye, moderator } satisfies Record<
  string,
  ModelModule
>;

export type ModelName = keyof typeof MODELS;
