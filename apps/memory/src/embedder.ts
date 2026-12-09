/** The MiniLM lazy embedder: all-MiniLM-L6-v2 over vulcanus-ort, with the Python fallback shape.
 *
 * Contract (as the Python FastEmbedder): `start()` begins loading in the background and returns
 * at once — the first memory call never waits for a model download; `embed()` returns null while
 * the model is not loaded, and the store falls back to FTS5 keywords. When the model is ready,
 * `embed()` is fast (vectors already memoized by vulcanus-ort). One model per process.
 */
import type { Embedder } from "vulcanus-kit";
import type { loadEmbedder } from "vulcanus-ort";
import type { Embedder as MemoryEmbedder } from "./store";

export type EmbedderLoader = typeof loadEmbedder;

/** vulcanus-ort is imported only when embeddings start: a bundle shipped without it (the desktop's
 *  bundled memory server) still runs, on FTS5 keywords. */
const ort = () => import("vulcanus-ort");
const defaultLoad: EmbedderLoader = async (options) => (await ort()).loadEmbedder(options);

export class MiniLmEmbedder implements MemoryEmbedder {
  private started = false;
  private ready: Embedder | null = null;
  private failed = false;
  private cacheDir?: string;
  private load: EmbedderLoader;

  /**
   * `cacheDir` caches the model; `load` is the loader (vulcanus-ort's by default), injectable
   * for offline tests.
   */
  constructor(options: { cacheDir?: string; load?: EmbedderLoader } = {}) {
    this.cacheDir = options.cacheDir;
    this.load = options.load ?? defaultLoad;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    ort()
      .then(({ EMBED_MINI_LM_MODEL, EMBED_MINI_LM_REVISION }) =>
        this.load({ model: EMBED_MINI_LM_MODEL, revision: EMBED_MINI_LM_REVISION, cacheDir: this.cacheDir }),
      )
      .then((e) => {
        if (e) this.ready = e;
        else this.failed = true;
      })
      .catch(() => {
        this.failed = true;
      });
  }

  async embed(texts: string[]): Promise<number[][] | null> {
    if (!this.started || this.failed || !this.ready) return null;
    if (!texts.length) return [];
    try {
      const out = await this.ready.embed(texts);
      return out.map((row: ArrayLike<number>) => Array.from(row));
    } catch {
      this.failed = true;
      return null;
    }
  }

  /** For tests: true once the pipeline resolved (ready or failed). */
  get idle(): boolean {
    return this.started && (this.ready !== null || this.failed);
  }

  /** For tests: the ready extractor, or null while loading/failed. */
  get readyExtractor(): Embedder | null {
    return this.ready;
  }
}

export function defaultEmbedder(cacheDir?: string): MemoryEmbedder {
  return new MiniLmEmbedder({ cacheDir });
}
