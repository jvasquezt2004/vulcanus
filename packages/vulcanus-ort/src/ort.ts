/** Lazy embeddings for the search engine (packages/vulcanus-ort).
 *
 * One model per process, like the Python side (packages/mcp-toolkit/src/mcp_toolkit/search.py): the gateway warms it
 * after `tools/list` or `search_tools` is called, in the background, and any failure leaves BM25 alone. The model
 * is downloaded from Hugging Face on first run (cached in the cache directory) — nothing is bundled.
 */
import * as os from "node:os";
import * as path from "node:path";
import type { Embedder } from "vulcanus-kit";

export const EMBED_MODEL = "intfloat/multilingual-e5-small";
/** Pinned revision of the model: never silently change the embedding space mid-flight. */
export const EMBED_REVISION = "614241f622f53c4eeff9890bdc4f31cfecc418b3";

/**
 * The MiniLM model for the memory app: `sentence-transformers/all-MiniLM-L6-v2`, 384-dim — the
 * exact space the Python memory server stores its float32 BLOBs in. The ONNX export of that
 * model is what transformers.js loads (the PyTorch checkpoint cannot be read by ORT). Memory
 * passes model+revision explicitly; the gateway keeps the e5-small default. One model per
 * process is fine — memory and gateway are different processes, and the cache key includes both
 * the model identity and the cache dir.
 */
export const EMBED_MINI_LM_MODEL = "onnx-community/all-MiniLM-L6-v2-ONNX";
export const EMBED_MINI_LM_REVISION = "aff7a1dc4e8a1ea593e6ea21e95c22ef0a25966f";

export interface EmbedderOptions {
  /** Where to cache the model: default env VULCANUS_CACHE_DIR, else <XDG_DATA_HOME>/vulcanus/models. */
  cacheDir?: string;
  model?: string;
  revision?: string;
  /** Injected for tests — a fake pipeline instead of the real @huggingface/transformers loader. */
  pipeline?: OrtPipelineFactory;
}

/** The shape the feature-extraction pipeline returns. */
export interface Extractor {
  (texts: string | string[], options?: { pooling?: string; normalize?: boolean }): Promise<TensorLike>;
}

export interface OrtPipelineFactory {
  (task: "feature-extraction", model: string, options?: { revision?: string; cache_dir?: string }): Promise<Extractor>;
}

export interface TensorLike {
  dims: number[];
  tolist(): number[][] | number[];
}

/** Default models directory: $VULCANUS_CACHE_DIR or $XDG_DATA_HOME/vulcanus/models. */
export function defaultModelsDir(): string {
  const env = process.env.VULCANUS_CACHE_DIR?.trim();
  if (env) return env;
  const xdg = process.env.XDG_DATA_HOME;
  const home = process.env.HOME ?? os.homedir();
  if (xdg) return path.join(xdg, "vulcanus", "models");
  return path.join(home, ".local", "share", "vulcanus", "models");
}

// One model per process: the gateway re-builds its search engine on every server change, the model is not reloaded.
let cached: { key: string; promise: Promise<Embedder | null> } | null = null;

/** Load (or reuse the already-loading) embedding model. Resolves null on any failure — BM25-only search. */
export async function loadEmbedder(options: EmbedderOptions = {}): Promise<Embedder | null> {
  const key = `${options.model ?? EMBED_MODEL}@${options.revision ?? EMBED_REVISION}:${options.cacheDir ?? defaultModelsDir()}`;
  if (cached && cached.key === key) return cached.promise;
  const promise = doLoad(options);
  cached = { key, promise };
  return promise;
}

async function doLoad(options: EmbedderOptions): Promise<Embedder | null> {
  const cacheDir = options.cacheDir ?? defaultModelsDir();
  const model = options.model ?? EMBED_MODEL;
  const revision = options.revision ?? EMBED_REVISION;
  try {
    let pipeline: OrtPipelineFactory | undefined = options.pipeline;
    if (!pipeline) {
      const mod = await import("@huggingface/transformers");
      mod.env.cacheDir = cacheDir;
      pipeline = mod.pipeline as unknown as OrtPipelineFactory;
    }
    const extractor = await pipeline("feature-extraction", model, { revision, cache_dir: cacheDir });
    return createEmbedder(extractor);
  } catch {
    // Offline, no disk, no model: BM25 still works.
    return null;
  }
}

/** Wrap a feature-extraction extractor as an Embedder over mean-pooled, normalized vectors. */
export function createEmbedder(extractor: Extractor): Embedder {
  return {
    async embed(texts: string[]) {
      if (!texts.length) return [];
      const out = await extractor(texts, { pooling: "mean", normalize: true });
      const rows = out.tolist();
      // Tensor [n, dim] tolist()s to number[][] — defensive straight shape:
      if (rows.length === texts.length && rows.every((r) => Array.isArray(r))) return rows as number[][];
      if (rows.length === texts.length) return rows as unknown as number[][];
      // Single-row flattening variants: pad or trim to the requested count.
      const flattened = rows.flat();
      if (texts.length === 1) return [flattened as number[]];
      return rows as number[][];
    },
  };
}
