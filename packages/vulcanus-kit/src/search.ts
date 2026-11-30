/** Pure-TypeScript BM25 + RRF fusion.
 *
 * Ported from packages/mcp-toolkit/src/mcp_toolkit/search.py: same k1/b, the same tokenization,
 * the same rank fusion, so the search results of the TypeScript gateway match the Python one.
 */

export const RRF_K = 60;

/** The text of a tool: everything in it is indexed. */
export function tokens(text: string): string[] {
  return (
    text
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .match(/[a-z0-9+]+/g) ?? []
  );
}

/** The words of a request worth matching literally. One- and two-letter words are left out: in any language they
 * ("de", "la", "es", "is", "x") collide with the language codes and column names of the tool descriptions. */
export function keywords(query: string): string[] {
  return tokens(query).filter((w) => w.length > 2 || /\d/.test(w));
}

export class BM25 {
  constructor(
    public readonly k1 = 1.5,
    public readonly b = 0.75,
  ) {}

  private docs: string[][] = [];
  private docLen: number[] = [];
  private avgLen = 0.0;
  private df = new Map<string, number>();
  private n = 0;

  index(tokenizedDocs: string[][]): void {
    this.docs = [...tokenizedDocs];
    this.n = this.docs.length;
    this.docLen = this.docs.map((doc) => doc.length);
    this.avgLen = this.n ? this.docLen.reduce((a, b) => a + b, 0) / this.n : 0.0;
    this.df = new Map();
    for (const doc of this.docs) {
      for (const term of new Set(doc)) {
        this.df.set(term, (this.df.get(term) ?? 0) + 1);
      }
    }
  }

  getScores(queryWords: string[]): number[] {
    const scores = new Array<number>(this.n).fill(0.0);
    for (let i = 0; i < this.n; i++) {
      const doc = this.docs[i];
      const tf = new Map<string, number>();
      for (const term of doc) tf.set(term, (tf.get(term) ?? 0) + 1);
      let score = 0.0;
      for (const word of new Set(queryWords)) {
        const df = this.df.get(word) ?? 0;
        if (df === 0) continue;
        const idf = Math.log((this.n - df + 0.5) / (df + 0.5) + 1);
        const f = tf.get(word) ?? 0;
        score += (idf * (f * (this.k1 + 1))) / (f + this.k1 * (1 - this.b + (this.b * this.docLen[i]) / this.avgLen));
      }
      scores[i] = score;
    }
    return scores;
  }
}

/** The rank of each score, best first (0 = highest). Ties keep their index order. */
export function ranks(scores: number[]): number[] {
  const r = new Array<number>(scores.length).fill(0);
  const order = scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a]);
  for (let rank = 0; rank < order.length; rank++) {
    r[order[rank]] = rank;
  }
  return r;
}

/** A model that turns texts into 384-dim vectors. The implementation lives in vulcanus-ort. */
export interface Embedder {
  embed(texts: string[]): Promise<ArrayLike<number>[]>;
}

export interface HybridSearchDeps {
  /** Loads the embedding model and returns it, or null when unavailable. Called at most once, in the background. */
  loadEmbedder?: () => Promise<Embedder | null>;
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0.0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/** BM25 over the words plus a small embedding model over the meaning, fused by rank (RRF).
 *
 * `texts` is everything a tool says (name, description, parameters), for the words. `summaries` is what each tool does,
 * for the meaning: parameter lists dilute it and do not fit in the model's input anyway. */
export class HybridSearch {
  private bm25: BM25 | null = null;
  private vectors: ArrayLike<number>[] | null = null;
  private embedder: Embedder | null = null;
  /** Whether the embedding model is loading in the background. */
  warming = false;
  private loadPromise: Promise<void> | null = null;

  constructor(
    public readonly texts: string[],
    public readonly useEmbeddings = true,
    public readonly summaries: string[] = texts,
    private readonly deps: HybridSearchDeps = {},
  ) {
    if (texts.length) {
      this.bm25 = new BM25();
      this.bm25.index(texts.map((t) => {
        const tk = tokens(t);
        return tk.length ? tk : ["_"];
      }));
    }
  }

  /** Load the model and embed the tools in the background, once. Failing or being unavailable leaves BM25 alone. */
  warm(): void {
    if (!this.useEmbeddings || this.warming || !this.deps.loadEmbedder) return;
    this.warming = true;
    this.loadPromise = this.load();
  }

  /** Resolves once the background embedding load has finished (or given up). Tests use it to avoid races. */
  async waitForLoad(): Promise<void> {
    await this.loadPromise;
  }

  private async load(): Promise<void> {
    try {
      if (!this.deps.loadEmbedder) return;
      const embedder = await this.deps.loadEmbedder();
      if (!embedder) return;
      const vectors = await embedder.embed(this.summaries.map((s) => `passage: ${s}`));
      this.embedder = embedder;
      this.vectors = vectors;
    } catch {
      // Offline, no disk: keep working with BM25 alone.
    }
  }

  /** [(index, score)] best first; empty when nothing matches. */
  async search(query: string, k = 5): Promise<[number, number][]> {
    if (this.bm25 === null) return [];
    this.warm();
    const words = keywords(query);
    const lists: number[][] = [
      words.length ? this.bm25.getScores(words) : new Array(this.texts.length).fill(0.0),
    ];
    if (this.embedder !== null && this.vectors !== null) {
      const [queryVec] = await this.embedder.embed([`query: ${query}`]);
      lists.push(this.vectors.map((v) => dot(v, queryVec)));
    }
    const fused = new Array<number>(this.texts.length).fill(0.0);
    for (let j = 0; j < lists.length; j++) {
      const s = lists[j];
      const r = ranks(s);
      for (let i = 0; i < s.length; i++) {
        if (s[i] > 0 || j > 0) {
          // BM25 only votes for texts it matched
          fused[i] += 1.0 / (RRF_K + r[i] + 1);
        }
      }
    }
    const order = fused.map((_, i) => i).sort((a, b) => fused[b] - fused[a]).slice(0, k);
    return order.filter((i) => fused[i] > 0).map((i) => [i, fused[i]] as [number, number]);
  }
}
