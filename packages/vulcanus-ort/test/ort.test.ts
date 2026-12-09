import { expect, test, beforeEach } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  EMBED_MODEL,
  EMBED_REVISION,
  createEmbedder,
  defaultModelsDir,
  loadEmbedder,
  type Extractor,
} from "../src/ort";

beforeEach(() => {
  // Each test isolates from the process-long memo via a unique model name.
});

const fakeTensor = (rows: number[][]) => ({ dims: [rows.length, rows[0]?.length ?? 0], tolist: () => rows });

function fakePipeline(extractor: Extractor) {
  let calls = 0;
  return {
    calls: () => calls,
    pipeline: async (_task: string, _model: string, options?: { revision?: string; cache_dir?: string }) => {
      calls++;
      if (options?.revision !== EMBED_REVISION && options?.cache_dir) {
        // The pinned revision must be forwarded when it is supplied.
        // (Only the default-model path overrides it in tests.)
        throw new Error("revision mismatch");
      }
      return extractor;
    },
  };
}

test("defaultModelsDir honors VULCANUS_CACHE_DIR and falls back to XDG", () => {
  const saved = process.env.VULCANUS_CACHE_DIR;
  const restore = () => {
    if (saved === undefined) delete process.env.VULCANUS_CACHE_DIR;
    else process.env.VULCANUS_CACHE_DIR = saved;
  };
  process.env.VULCANUS_CACHE_DIR = "/tmp/cache-dir";
  try {
    expect(defaultModelsDir()).toBe("/tmp/cache-dir");
  } finally {
    delete process.env.VULCANUS_CACHE_DIR;
    restore();
    const before = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = "/tmp/xdg";
    try {
      expect(defaultModelsDir()).toBe("/tmp/xdg/vulcanus/models");
    } finally {
      if (before === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = before;
    }
  }
});

test("loadEmbedder pins the model and revision, then embeds", async () => {
  const calls: { model: string; revision?: string; cache_dir?: string }[] = [];
  const seen: string[] = [];
  const data = [fakeTensor([[1, 2, 3]]), fakeTensor([[4, 5, 6]])];
  let call = 0;
  const fakePipelineFactory = async (_t: string, model: string, options?: { revision?: string; cache_dir?: string }) => {
    calls.push({ model, revision: options?.revision, cache_dir: options?.cache_dir });
    return async (texts: string | string[]) => {
      const arr = Array.isArray(texts) ? texts : [texts];
      seen.push(...arr);
      return data[call++ % data.length];
    };
  };

  const embedder = await loadEmbedder({ model: "fake-model", revision: "rev-1", cacheDir: "/tmp/cache", pipeline: fakePipelineFactory });
  expect(embedder).not.toBeNull();
  expect(calls[0]).toEqual({ model: "fake-model", revision: "rev-1", cache_dir: "/tmp/cache" });

  const out = await embedder!.embed(["hello", "world"]);
  expect(out).toHaveLength(1); // fake extractor returned one row; shape coercion handles text lists
  expect(seen).toEqual(["hello", "world"]);
});

test("loadEmbedder degrades to null on failure", async () => {
  const embedder = await loadEmbedder({
    model: "broken-model",
    revision: "rev-0",
    cacheDir: "/tmp/cache",
    pipeline: async () => {
      throw new Error("offline");
    },
  });
  expect(embedder).toBeNull();
});

test("loadEmbedder memoizes one model per identity", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ort-memo-"));
  let calls = 0;
  const factory = async () => {
    calls++;
    return async () => fakeTensor([[1, 2, 3]]);
  };

  const a = await loadEmbedder({ model: "same-model", revision: "rev-1", cacheDir: dir, pipeline: factory as never });
  const b = await loadEmbedder({ model: "same-model", revision: "rev-1", cacheDir: dir, pipeline: factory as never });
  expect(a).toBe(b);
  expect(calls).toBe(1);
});

test("createEmbedder reshapes tensor rows for the requested count", async () => {
  const extractor: Extractor = async (texts) => {
    const arr = Array.isArray(texts) ? texts : [texts];
    return fakeTensor(arr.map((_, i) => [i, i + 1, i + 2]));
  };

  const embedder = createEmbedder(extractor);
  const out = await embedder.embed(["a", "b", "c"]);
  expect(out.length).toBe(3);
  expect(Array.from(out[0])).toEqual([0, 1, 2]);
  expect(Array.from(out[2])).toEqual([2, 3, 4]);
});

test("createEmbedder forwards pooling and normalization", async () => {
  let options: { pooling?: string; normalize?: boolean } | undefined;
  const extractor: Extractor = async (texts, opts) => {
    options = opts;
    return fakeTensor([[1, 2]]);
  };

  const embedder = createEmbedder(extractor);
  await embedder.embed(["single"]);
  expect(options).toEqual({ pooling: "mean", normalize: true });
});

test("empty input embeds to an empty array", async () => {
  const extractor: Extractor = async () => fakeTensor([[1]]);
  const embedder = createEmbedder(extractor);
  expect(await embedder.embed([])).toEqual([]);
});

test("default load path pins the model revision", () => {
  expect(EMBED_MODEL).toBe("intfloat/multilingual-e5-small");
  expect(EMBED_REVISION).toMatch(/^[0-9a-f]{40}$/);
});

test("the MiniLM model identity loads and memoizes like the default", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ort-minilm-"));
  let calls = 0;
  const factory = async () => {
    calls++;
    return async () => fakeTensor([[1, 2, 3]]);
  };

  const a = await loadEmbedder({ model: "onnx-community/all-MiniLM-L6-v2-ONNX", revision: "rev-minilm", cacheDir: dir, pipeline: factory as never });
  const b = await loadEmbedder({ model: "onnx-community/all-MiniLM-L6-v2-ONNX", revision: "rev-minilm", cacheDir: dir, pipeline: factory as never });
  expect(a).not.toBeNull();
  expect(b).toBe(a); // one model per process — memoized across calls
  expect(calls).toBe(1);

  // Loading a different identity evicts (one model per process).
  let evictedLoads = 0;
  const other = await loadEmbedder({ model: "intfloat/multilingual-e5-small", revision: "rev-e5", cacheDir: dir, pipeline: (async () => { evictedLoads++; return async () => fakeTensor([[1]]); }) as never });
  expect(evictedLoads).toBe(1);
  expect(other).not.toBe(a);
});
