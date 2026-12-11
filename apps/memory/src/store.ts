/** The memory engine — ported from the retired Python memory-mcp (store.py); its databases open unchanged.
 *
 * No MCP in here: it takes plain values and returns plain objects, so it can be tested and reused.
 * Same schema, same meta keys, same write semantics, same float32 BLOB layout as Python:
 * an existing Python-created memory.db is read and written losslessly.
 *
 * Bun's sqlite is synchronous and single-threaded, so no lock is needed: every method is
 * synchronous up to the (async) embedder.
 */
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";

export const KINDS = ["fact", "preference", "episode", "summary", "core"] as const;
export const HISTORY = ["active", "superseded", "invalidated", "archived"] as const;
export const DAY = 86400.0;
export const RRF_K = 60;
export const VEC_MIN = 0.25; // below this cosine a vector hit is noise, not a memory
export const SIMILAR_COS = 0.55;
export const SIMILAR_JACCARD = 0.5;
export const CLUSTER_COS = 0.8;
export const CLUSTER_JACCARD = 0.5;
export const HALF_LIFE_DAYS = 30.0;
export const SWEEP_THRESHOLD = 0.05;
export const CLUSTER_POOL = 400;

export const STOPWORDS = new Set("a an the and or not of to in on at is are was were be do does did what where who when how which that this it for with as by".split(" "));

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS memories (
    id            INTEGER PRIMARY KEY,
    text          TEXT NOT NULL,
    kind          TEXT NOT NULL DEFAULT 'fact',
    scope         TEXT NOT NULL DEFAULT 'user',
    importance    REAL NOT NULL DEFAULT 0.5,
    confidence    REAL NOT NULL DEFAULT 1.0,
    pinned        INTEGER NOT NULL DEFAULT 0,
    status        TEXT NOT NULL DEFAULT 'active',
    valid_from    REAL NOT NULL,
    valid_to      REAL,
    recorded_at   REAL NOT NULL,
    superseded_by INTEGER,
    source        TEXT,
    access_count  INTEGER NOT NULL DEFAULT 0,
    last_accessed REAL,
    embedding     BLOB
);
CREATE INDEX IF NOT EXISTS memories_status_scope ON memories(status, scope);
CREATE TABLE IF NOT EXISTS entities (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    norm TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS entity_aliases (
    alias_norm TEXT PRIMARY KEY,
    alias      TEXT NOT NULL,
    entity_id  INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_entities (
    memory_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    entity_id INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    PRIMARY KEY (memory_id, entity_id)
);
CREATE INDEX IF NOT EXISTS memory_entities_entity ON memory_entities(entity_id);
CREATE TABLE IF NOT EXISTS memory_sources (
    summary_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    source_id  INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    PRIMARY KEY (summary_id, source_id)
);
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(text, tokenize = 'porter unicode61 remove_diacritics 2');
`;

export const COLUMNS =
  "m.id, m.text, m.kind, m.scope, m.importance, m.confidence, m.pinned, m.status, m.valid_from, m.valid_to, m.recorded_at, " +
  "m.superseded_by, m.source, m.access_count, m.last_accessed";

export class MemoryStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemoryStoreError";
  }
}

export function defaultPath(): string {
  if (process.env.VULCANUS_MEMORY_DB) return path.resolve(process.env.VULCANUS_MEMORY_DB);
  const xdg = process.env.XDG_DATA_HOME || path.join(process.env.HOME ?? "", ".local", "share");
  return path.join(xdg, "vulcanus", "memory.db");
}

/** ISO-8601 second precision, UTC: "2026-03-01T12:00:00Z". */
export function iso(t: number | null | undefined): string | null {
  if (t === null || t === undefined) return null;
  return new Date(t * 1000).toISOString().replace(/\.\d+Z$/, "Z");
}

/** Parses a float-seconds timestamp, an ISO string, or null (unknown → now). Throws on garbage. */
export function parseTime(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  const trimmed = value.trim();
  const t = new Date(trimmed.replace(/Z$/i, "+00:00"));
  if (isNaN(t.getTime())) {
    throw new MemoryStoreError(`${trimmed} is not an ISO date: use 2026-03-01 or 2026-03-01T12:00:00Z`);
  }
  return t.getTime() / 1000;
}

export function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
}

export function squash(text: string): string {
  return text.toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

/** Every word quoted, so '-', quotes, AND/OR/NOT and brackets in what the agent typed are just words. */
export function ftsQuery(text: string): string {
  const found = words(text);
  const filtered = found.filter((w) => !STOPWORDS.has(w));
  const distinct = [...new Set(filtered.length ? filtered : found)];
  return distinct.map((w) => `"${w}"`).join(" OR ");
}

export function jaccard(a: string, b: string): number {
  const x = new Set(words(a));
  const y = new Set(words(b));
  const intersection = [...x].filter((w) => y.has(w)).length;
  const union = new Set([...x, ...y]).size;
  return union ? intersection / union : 0.0;
}

export function checkUnit(name: string, value: number): number {
  if (!(0.0 <= value && value <= 1.0)) {
    throw new MemoryStoreError(`${name} must be between 0 and 1, got ${value}`);
  }
  return value;
}

export const SECRETS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}/, "an API key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "an AWS access key"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, "a GitHub token"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, "a Slack token"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, "a JWT"],
  // "password: hunter2", "the api key is x9f3...": a value after the word, with a digit or symbol
  [/\b(?:pass(?:word|wd)?|pwd|secret|api[ _-]?key|token)\b\s*(?:is|=|:)\s*(?=\S*[\d!@#$%^&*])\S{6,}/i, "a credential"],
];

export function looksLikeSecret(text: string): string | null {
  for (const [pattern, what] of SECRETS) {
    if (pattern.test(text)) return what;
  }
  return null;
}

export function refuseSecrets(text: string): void {
  const what = looksLikeSecret(text);
  if (what) {
    throw new MemoryStoreError(
      `This looks like ${what}, so it was not stored: memory is not a safe place for credentials. ` +
      "Tell the user you will not keep it and suggest a password manager.",
    );
  }
}

export interface Memory {
  id: number;
  text: string;
  kind: string;
  scope: string;
  importance: number;
  confidence: number;
  pinned: boolean;
  status: string;
  valid_from: number;
  valid_to: number | null;
  recorded_at: number;
  superseded_by: number | null;
  source: string | null;
  access_count: number;
  last_accessed: number | null;
  entities: string[];
}

export interface Similar {
  memory: Memory;
  similarity: number;
}

export interface Remembered {
  memory: Memory;
  created: boolean;
  similar: Similar[];
}

export interface Hit {
  memory: Memory;
  score: number;
  via: string | null;
}

export interface Updated {
  memory: Memory;
  previous: Memory | null;
}

export interface Forgotten {
  mode: string;
  memories: Memory[];
  applied: boolean;
  needs_confirmation: boolean;
  missing: number[];
  skipped: number[];
}

export interface Cluster {
  memories: Memory[];
  entities: string[];
  reason: string;
}

/** Converts a memory to the plain dict both live exports and the wire results use. */
export function memoryToDict(m: Memory): Record<string, unknown> {
  return {
    id: m.id,
    text: m.text,
    kind: m.kind,
    scope: m.scope,
    importance: m.importance,
    confidence: m.confidence,
    pinned: m.pinned,
    status: m.status,
    superseded_by: m.superseded_by,
    source: m.source,
    access_count: m.access_count,
    entities: m.entities,
    valid_from: iso(m.valid_from),
    valid_to: iso(m.valid_to),
    recorded_at: iso(m.recorded_at),
    last_accessed: iso(m.last_accessed),
  };
}

/** Round to 3 decimals like Python's round(x, 3) — verified to match Python on typical values. */
export function round3(value: number): number {
  return Number(value.toFixed(3));
}

export interface MemoryRow {
  id: number;
  text: string;
  kind: string;
  scope: string;
  importance: number;
  confidence: number;
  pinned: number | boolean;
  status: string;
  valid_from: number;
  valid_to: number | null;
  recorded_at: number;
  superseded_by: number | null;
  source: string | null;
  access_count: number;
  last_accessed: number | null;
  embedding?: Uint8Array | null;
  via?: string | null;
}

/** The runtime embedder contract. `embed` is awaited; returning null means "not ready" (FTS only). */
export interface Embedder {
  start?(): void;
  embed(texts: string[]): Promise<number[][] | null>;
}

/** One memory as stored, ready for the wire. */
export function memoryFromRow(row: MemoryRow, entities: string[]): Memory {
  return {
    id: row.id,
    text: row.text,
    kind: row.kind,
    scope: row.scope,
    importance: row.importance,
    confidence: row.confidence,
    pinned: Boolean(row.pinned),
    status: row.status,
    valid_from: row.valid_from,
    valid_to: row.valid_to,
    recorded_at: row.recorded_at,
    superseded_by: row.superseded_by,
    source: row.source,
    access_count: row.access_count,
    last_accessed: row.last_accessed,
    entities,
  };
}

export class MemoryStore {
  path: string;
  embedder: Embedder | null;
  clock: () => number;
  auto_sweep: boolean;
  auto_sweep_scopes: string[] | null = null;
  private db: Database | null = null;

  constructor(path: string | { path: string }, embedder: Embedder | null = null, clock: () => number = () => Date.now() / 1000, auto_sweep = false) {
    this.path = typeof path === "string" ? path : path.path;
    this.embedder = embedder;
    this.clock = clock;
    this.auto_sweep = auto_sweep;
  }

  /** Opened on first use, so building a store never touches the user's data. */
  get handle(): Database {
    if (!this.db) {
      fs.mkdirSync(path.dirname(this.path), { recursive: true });
      const db = new Database(this.path);
      db.exec("PRAGMA foreign_keys = ON");
      db.exec("PRAGMA journal_mode = WAL");
      db.exec(SCHEMA);
      this.db = db;
      if (this.embedder) this.embedder.start?.();
    }
    return this.db!;
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  /** Embeds texts; null when the model is not ready, unavailable, or fails. */
  private async embed(texts: string[]): Promise<number[][] | null> {
    if (!this.embedder || !texts.length) return null;
    try {
      return await this.embedder.embed(texts);
    } catch {
      return null;
    }
  }

  private blob(vector: number[] | null): Uint8Array | null {
    if (vector === null) return null;
    const floats = new Float32Array(vector.map((v) => Number(v)));
    return new Uint8Array(floats.buffer);
  }

  private rowToVector(row: MemoryRow): number[] | null {
    const blob = row.embedding;
    if (!blob) return null;
    const bytes = blob instanceof Uint8Array ? blob : new Uint8Array(blob);
    // Recopy into a fresh aligned buffer: the source may carry an offset that is not a multiple of 4.
    const aligned = new Uint8Array(bytes.byteLength);
    aligned.set(bytes);
    return Array.from(new Float32Array(aligned.buffer));
  }

  private async embedPending(): Promise<void> {
    for (let i = 0; i < 8; i++) {
      const rows = this.handle
        .prepare("SELECT id, text FROM memories WHERE embedding IS NULL LIMIT 256")
        .all() as { id: number; text: string }[];
      if (!rows.length) return;
      const vectors = await this.embed(rows.map((r) => r.text));
      if (!vectors) return;
      this.handle.exec("BEGIN");
      try {
        const update = this.handle.prepare("UPDATE memories SET embedding = ? WHERE id = ?");
        for (const [v, r] of vectors.map((v, i) => [v, rows[i]!] as [number[], { id: number }])) {
          update.run(this.blob(v), r.id);
        }
        this.handle.exec("COMMIT");
      } catch (e) {
        this.handle.exec("ROLLBACK");
        throw e;
      }
    }
  }

  pendingEmbeddings(): number {
    const row = this.handle.prepare("SELECT COUNT(*) AS n FROM memories WHERE embedding IS NULL").get() as { n: number };
    return row.n;
  }

  private hydrate(rows: MemoryRow[]): Memory[] {
    const ids = rows.map((r) => r.id);
    const names = new Map<number, string[]>();
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const placeholders = chunk.map(() => "?").join(",");
      const links = this.handle
        .prepare(
          `SELECT me.memory_id AS memory_id, e.name AS name FROM memory_entities me JOIN entities e ON e.id = me.entity_id ` +
          `WHERE me.memory_id IN (${placeholders}) ORDER BY me.rowid`,
        )
        .all(...chunk) as { memory_id: number; name: string }[];
      for (const link of links) {
        if (!names.has(link.memory_id)) names.set(link.memory_id, []);
        names.get(link.memory_id)!.push(link.name);
      }
    }
    return rows.map((r) => memoryFromRow(r, names.get(r.id) ?? []));
  }

  private rows(ids: Iterable<number>): MemoryRow[] {
    const dedup = [...new Set(ids)];
    const out: MemoryRow[] = [];
    for (let i = 0; i < dedup.length; i += 500) {
      const chunk = dedup.slice(i, i + 500);
      const placeholders = chunk.map(() => "?").join(",");
      const part = this.handle
        .prepare(`SELECT ${COLUMNS} FROM memories m WHERE m.id IN (${placeholders})`)
        .all(...chunk) as MemoryRow[];
      out.push(...part);
    }
    const order = new Map(dedup.map((id, i) => [id, i]));
    return out.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }

  private load(ids: Iterable<number>): Memory[] {
    return this.hydrate(this.rows(ids));
  }

  get(id: number): Memory | null {
    const found = this.load([id]);
    return found[0] ?? null;
  }

  private require(id: number): Memory {
    const memory = this.get(id);
    if (!memory) throw new MemoryStoreError(`memory ${id} not found`);
    return memory;
  }

  coreMemories(): Memory[] {
    if (!this.db && !fs.existsSync(this.path)) return [];
    const rows = this.handle
      .prepare(
        `SELECT ${COLUMNS} FROM memories m WHERE m.status = 'active' AND (m.pinned = 1 OR m.kind = 'core') ` +
        `ORDER BY m.pinned DESC, m.importance DESC, m.recorded_at DESC, m.id`,
      )
      .all() as MemoryRow[];
    return this.hydrate(rows);
  }

  startupMemories(scopes: string[], limit = 50): Memory[] {
    if (!this.db && !fs.existsSync(this.path)) return [];
    const { where, params } = this.where({ scope: scopes });
    const rows = this.handle
      .prepare(
        `SELECT ${COLUMNS} FROM memories m WHERE ${where} ` +
        "ORDER BY m.pinned DESC, (m.kind = 'core') DESC, m.importance DESC, m.recorded_at DESC, m.id LIMIT ?",
      )
      .all(...params, limit) as MemoryRow[];
    return this.hydrate(rows).filter(
      (m) =>
        !looksLikeSecret(m.text) &&
        !m.text.includes("\n") &&
        !m.text.includes("\r") &&
        !/(?:^|\s)(?:user|assistant|system):\s/i.test(m.text),
    );
  }

  sourcesOf(id: number): Memory[] {
    const rows = this.handle
      .prepare("SELECT source_id FROM memory_sources WHERE summary_id = ? ORDER BY source_id")
      .all(id) as { source_id: number }[];
    return this.load(rows.map((r) => r.source_id));
  }

  /** The WHERE fragment + params shared by every read query. */
  private where(options: {
    scope?: string | string[] | null;
    kind?: string | null;
    entity?: string | null;
    as_of?: number | null;
    include_history?: boolean;
  }): { where: string; params: (string | number | null)[] } {
    const clauses: string[] = [];
    const params: (string | number | null)[] = [];
    if (options.as_of !== null && options.as_of !== undefined) {
      // what was true then: current, replaced or retracted later, but not swept or folded away
      clauses.push("m.status IN ('active','superseded','invalidated') AND m.valid_from <= ? AND (m.valid_to IS NULL OR m.valid_to > ?)");
      params.push(options.as_of, options.as_of);
    } else if (!options.include_history) {
      clauses.push("m.status = 'active'");
    }
    if (options.scope) {
      const scopes = Array.isArray(options.scope) ? options.scope : [options.scope];
      clauses.push(`m.scope IN (${scopes.map(() => "?").join(",")})`);
      params.push(...scopes);
    }
    if (options.kind) {
      clauses.push("m.kind = ?");
      params.push(options.kind);
    }
    if (options.entity) {
      const found = this.findEntity(options.entity);
      clauses.push("m.id IN (SELECT memory_id FROM memory_entities WHERE entity_id = ?)");
      params.push(found ? found.id : -1);
    }
    return { where: clauses.length ? clauses.join(" AND ") : "1", params };
  }

  retention(row: MemoryRow | Memory): number {
    if (row.pinned) return 1.0;
    const age = Math.max(0.0, (this.clock() - (row.last_accessed ?? row.recorded_at)) / DAY);
    return Math.pow(0.5, age / (HALF_LIFE_DAYS * (1 + Math.log1p(row.access_count))));
  }

  private score(row: MemoryRow, relevance: number): number {
    return relevance * (0.6 + 0.4 * row.importance) * row.confidence * (0.7 + 0.3 * this.retention(row));
  }

  /** ({id: rank-fused score}, {id: cosine}) over keywords and, when a vector is given, meaning. */
  private async search(text: string, vector: number[] | null, where: string, params: (string | number | null)[], limit = 50): Promise<{ fused: Map<number, number>; cosine: Map<number, number> }> {
    let lexical: number[] = [];
    const match = ftsQuery(text);
    if (match) {
      lexical = (this.handle
        .prepare(
          `SELECT memories_fts.rowid AS id FROM memories_fts JOIN memories m ON m.id = memories_fts.rowid ` +
          `WHERE memories_fts MATCH ? AND ${where} ORDER BY bm25(memories_fts) LIMIT ?`,
        )
        .all(match, ...params, limit) as { id: number }[]).map((r) => r.id);
    }
    const cosine = new Map<number, number>();
    if (vector) {
      const rows = this.handle
        .prepare(`SELECT m.id, m.embedding FROM memories m WHERE m.embedding IS NOT NULL AND ${where}`)
        .all(...params) as MemoryRow[];
      for (const r of rows) {
        const rowVec = this.rowToVector(r);
        if (rowVec) {
          let sim = 0;
          for (let i = 0; i < rowVec.length; i++) sim += rowVec[i]! * vector[i]!;
          cosine.set(r.id, sim);
        }
      }
    }
    const semantic = [...cosine.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .filter(([, s]) => s >= VEC_MIN)
      .map(([id]) => id);
    const fused = new Map<number, number>();
    for (const ranking of [lexical, semantic]) {
      for (const [rank, i] of ranking.entries()) {
        fused.set(i, (fused.get(i) ?? 0) + 1.0 / (RRF_K + rank + 1));
      }
    }
    return { fused, cosine };
  }

  private async similar(text: string, vector: number[] | null, scope: string, exclude: number | null = null, limit = 5): Promise<Similar[]> {
    const { where, params } = this.where({ scope });
    const { fused, cosine } = await this.search(text, vector, where, params, 30);
    const out: [number, number][] = [];
    for (const row of this.rows(fused.keys())) {
      if (row.id === exclude) continue;
      const cos = cosine.get(row.id);
      const sim = cos !== undefined ? cos : jaccard(text, row.text);
      const bar = cos !== undefined ? SIMILAR_COS : SIMILAR_JACCARD;
      if (sim >= bar) out.push([sim, row.id]);
    }
    out.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
    const memories = new Map(this.load(out.slice(0, limit).map(([, id]) => id)).map((m) => [m.id, m]));
    return out.slice(0, limit).map(([s, id]) => ({ memory: memories.get(id)!, similarity: round3(s) }));
  }

  private findEntity(name: string): { id: number; name: string } | null {
    const norm = squash(name);
    const direct = this.handle.prepare("SELECT id, name FROM entities WHERE norm = ?").get(norm) as { id: number; name: string } | null;
    if (direct) return direct;
    return (this.handle
      .prepare("SELECT e.id AS id, e.name AS name FROM entity_aliases a JOIN entities e ON e.id = a.entity_id WHERE a.alias_norm = ?")
      .get(norm) as { id: number; name: string } | null);
  }

  async remember(text: string, options: {
    kind?: string;
    scope?: string;
    entities?: string[];
    importance?: number;
    confidence?: number;
    pinned?: boolean;
    source?: string | null;
    valid_from?: number | string | null;
  } = {}): Promise<Remembered> {
    const kind = options.kind ?? "fact";
    let scope = options.scope ?? "user";
    const importance = checkUnit("importance", options.importance ?? 0.5);
    const confidence = checkUnit("confidence", options.confidence ?? 1.0);
    const source = options.source ?? null;
    const pinned = options.pinned ?? false;
    let normalized = !text.includes("\n") ? text.split(/\s+/).filter(Boolean).join(" ") : text.trim();
    if (!normalized) throw new MemoryStoreError("text is empty");
    if (!KINDS.includes(kind as typeof KINDS[number])) {
      throw new MemoryStoreError(`kind must be one of ${KINDS.join(", ")}, got ${JSON.stringify(kind)}`);
    }
    refuseSecrets(normalized);
    scope = scope.trim() || "user";
    const entities = Array.isArray(options.entities) ? options.entities : [];
    await this.embedPending();
    // Saying the same thing again adds nothing but possibly new links.
    const existing = this.handle
      .prepare(`SELECT ${COLUMNS} FROM memories m WHERE m.status = 'active' AND m.scope = ?`)
      .all(scope) as MemoryRow[];
    for (const row of existing) {
      if (squash(row.text) === squash(normalized)) {
        this.handle.exec("BEGIN");
        try {
          this.link(row.id, entities);
          this.handle.exec("COMMIT");
        } catch (e) {
          this.handle.exec("ROLLBACK");
          throw e;
        }
        return { memory: this.load([row.id])[0]!, created: false, similar: [] };
      }
    }
    const vectors = await this.embed([normalized]);
    const vector = vectors ? vectors[0]! : null;
    const similar = await this.similar(normalized, vector, scope);
    this.handle.exec("BEGIN");
    let memoryId: number;
    try {
      memoryId = this.insert(normalized, {
        kind,
        scope,
        importance,
        confidence,
        pinned,
        source,
        valid_from: parseTime(options.valid_from) || this.clock(),
        vector,
      });
      this.link(memoryId, entities);
      this.handle.exec("COMMIT");
    } catch (e) {
      this.handle.exec("ROLLBACK");
      throw e;
    }
    const remembered = {
      memory: this.load([memoryId])[0]!,
      created: true,
      similar,
    };
    this.sweepIfDue();
    return remembered;
  }

  private insert(text: string, options: {
    kind: string;
    scope: string;
    importance: number;
    confidence: number;
    pinned: boolean;
    source: string | null;
    valid_from: number;
    status?: string;
    vector: number[] | null;
  }): number {
    const now = this.clock();
    const result = this.handle
      .prepare(
        "INSERT INTO memories(text, kind, scope, importance, confidence, pinned, status, valid_from, recorded_at, source, embedding) " +
        "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(text, options.kind, options.scope, options.importance, options.confidence, options.pinned ? 1 : 0,
           options.status ?? "active", options.valid_from, now, options.source, this.blob(options.vector));
    const id = Number(result.lastInsertRowid);
    this.handle.prepare("INSERT INTO memories_fts(rowid, text) VALUES (?, ?)").run(id, text);
    return id;
  }

  private link(memoryId: number, names: Iterable<string>): void {
    for (const name of names) {
      const norm = squash(name);
      if (!norm) continue;
      const row = this.findEntity(name);
      const entityId = row
        ? row.id
        : Number(this.handle
            .prepare("INSERT INTO entities(name, norm) VALUES (?, ?)")
            .run(name.split(/\s+/).filter(Boolean).join(" "), norm).lastInsertRowid);
      this.handle.prepare("INSERT OR IGNORE INTO memory_entities(memory_id, entity_id) VALUES (?, ?)").run(memoryId, entityId);
    }
  }

  private dropOrphanEntities(): void {
    this.handle.prepare("DELETE FROM entities WHERE id NOT IN (SELECT entity_id FROM memory_entities)").run();
  }

  async recall(query: string | null = null, options: {
    scope?: string | string[] | null;
    kind?: string | null;
    entity?: string | null;
    as_of?: number | string | null;
    include_history?: boolean;
    limit?: number;
    hops?: number;
    touch?: boolean;
  } = {}): Promise<Hit[]> {
    const limit = options.limit ?? 8;
    const hops = options.hops ?? 1;
    const touch = options.touch ?? true;
    const { where, params } = this.where({
      scope: options.scope,
      kind: options.kind,
      entity: options.entity,
      as_of: parseTime(options.as_of),
      include_history: options.include_history,
    });
    await this.embedPending();
    let hits: Hit[] = [];
    if (query === null || query === undefined || !query.trim()) {
      const rows = this.handle
        .prepare(`SELECT ${COLUMNS} FROM memories m WHERE ${where} ORDER BY m.pinned DESC, m.importance DESC, m.recorded_at DESC, m.id LIMIT ?`)
        .all(...params, limit) as MemoryRow[];
      const memories = this.hydrate(rows);
      hits = rows.map((r, i) => ({ memory: memories[i]!, score: r.importance, via: null }));
    } else {
      const vectors = await this.embed([query]);
      const { fused } = await this.search(query, vectors ? vectors[0]! : null, where, params);
      const top = fused.size ? Math.max(...fused.values()) : 0;
      if (fused.size) {
        const ranked = this.rows(fused.keys())
          .map((r) => ({ score: this.score(r, fused.get(r.id)! / top), row: r }))
          .sort((a, b) => b.score - a.score)
          .slice(0, limit);
        const memories = this.hydrate(ranked.map((p) => p.row));
        hits = memories.map((m, i) => ({ memory: m, score: Number(ranked[i]!.score.toFixed(4)), via: null }));
        hits = hits.concat(await this.neighbours(hits, where, params, hops, Math.max(1, Math.floor(limit / 2))));
      }
    }
    if (touch && hits.length) {
      const clock = this.clock();
      this.handle.exec("BEGIN");
      try {
        const update = this.handle.prepare("UPDATE memories SET access_count = access_count + 1, last_accessed = ? WHERE id = ?");
        for (const h of hits) update.run(clock, h.memory.id);
        this.handle.exec("COMMIT");
      } catch (e) {
        this.handle.exec("ROLLBACK");
        throw e;
      }
    }
    if (touch) this.sweepIfDue();
    return hits;
  }

  private async neighbours(seeds: Hit[], where: string, params: (string | number | null)[], hops: number, cap: number): Promise<Hit[]> {
    const seen = new Set(seeds.map((h) => h.memory.id));
    let frontier = [...seen];
    const found: Hit[] = [];
    for (let hop = 0; hop < hops; hop++) {
      if (!frontier.length || found.length >= cap) break;
      const placeholders = frontier.map(() => "?").join(",");
      const rows = this.handle
        .prepare(
          `SELECT ${COLUMNS}, e.name AS via FROM memory_entities a JOIN memory_entities b ON b.entity_id = a.entity_id AND b.memory_id != a.memory_id ` +
          `JOIN memories m ON m.id = b.memory_id JOIN entities e ON e.id = a.entity_id ` +
          `WHERE a.memory_id IN (${placeholders}) AND ${where} ORDER BY m.importance * m.confidence DESC, m.recorded_at DESC, m.id`,
        )
        .all(...frontier, ...params) as MemoryRow[];
      frontier = [];
      for (const row of rows) {
        if (seen.has(row.id) || found.length >= cap) continue;
        seen.add(row.id);
        frontier.push(row.id);
        found.push({ memory: this.hydrate([row])[0]!, score: 0.0, via: row.via ?? null });
      }
    }
    return found;
  }

  async update(id: number, options: {
    action?: "supersede" | "edit" | "restore";
    text?: string | null;
    importance?: number | null;
    confidence?: number | null;
    pinned?: boolean | null;
    entities?: string[] | null;
    valid_from?: number | string | null;
    by?: number | null;
  } = {}): Promise<Updated> {
    const action = options.action ?? "supersede";
    if (!["supersede", "edit", "restore"].includes(action)) {
      throw new MemoryStoreError("action must be supersede, edit or restore");
    }
    const old = this.require(id);
    if (action === "restore") {
      if (old.status === "superseded") {
        throw new MemoryStoreError(`memory ${id} is superseded by #${old.superseded_by}; restore the newer one's history by updating that instead`);
      }
      if (old.status === "active") throw new MemoryStoreError(`memory ${id} is already active`);
      this.handle.prepare("UPDATE memories SET status = 'active', valid_to = NULL WHERE id = ?").run(id);
      return { memory: this.require(id), previous: null };
    }
    if (old.status !== "active") {
      throw new MemoryStoreError(`memory ${id} is ${old.status}; only active memories can be updated (restore it first)`);
    }
    const importance = options.importance === null || options.importance === undefined ? old.importance : checkUnit("importance", options.importance);
    const confidence = options.confidence === null || options.confidence === undefined ? old.confidence : checkUnit("confidence", options.confidence);
    const text = options.text === null || options.text === undefined ? null : options.text.trim();
    if (text !== null && !text) throw new MemoryStoreError("text is empty");
    if (text !== null) refuseSecrets(text);
    const entities = options.entities === null || options.entities === undefined ? null : Array.isArray(options.entities) ? options.entities : [];
    const pinned = options.pinned === null || options.pinned === undefined ? old.pinned : options.pinned;
    if (action === "edit") {
      this.handle.exec("BEGIN");
      try {
        this.handle.prepare("UPDATE memories SET importance = ?, confidence = ?, pinned = ? WHERE id = ?").run(importance, confidence, pinned ? 1 : 0, id);
        if (text !== null && text !== old.text) {
          const vectors = await this.embed([text]);
          this.handle.prepare("UPDATE memories SET text = ?, embedding = ? WHERE id = ?").run(text, this.blob(vectors ? vectors[0]! : null), id);
          this.handle.prepare("DELETE FROM memories_fts WHERE rowid = ?").run(id);
          this.handle.prepare("INSERT INTO memories_fts(rowid, text) VALUES (?, ?)").run(id, text);
        }
        if (entities !== null) {
          this.handle.prepare("DELETE FROM memory_entities WHERE memory_id = ?").run(id);
          this.link(id, entities);
          this.dropOrphanEntities();
        }
        this.handle.exec("COMMIT");
      } catch (e) {
        this.handle.exec("ROLLBACK");
        throw e;
      }
      return { memory: this.require(id), previous: null };
    }
    // supersede
    const by = options.by === null || options.by === undefined ? null : options.by;
    if (by !== null) {
      if (by === id) throw new MemoryStoreError("a memory cannot be superseded by itself");
      const newer = this.require(by);
      if (newer.status !== "active") {
        throw new MemoryStoreError(`memory ${by} is ${newer.status}; only an active memory can replace another`);
      }
      const since = Math.max(newer.valid_from, old.valid_from);
      this.handle.prepare("UPDATE memories SET status = 'superseded', valid_to = ?, superseded_by = ?, pinned = 0 WHERE id = ?").run(since, by, id);
      return { memory: newer, previous: this.require(id) };
    }
    if (text === null) {
      throw new MemoryStoreError("superseding needs the new text (or `by`, an existing memory that replaces this one); to change only importance, confidence, pinned or entities use action='edit'");
    }
    const since = Math.max(parseTime(options.valid_from) || this.clock(), old.valid_from);
    const vectors = await this.embed([text]);
    this.handle.exec("BEGIN");
    let newId: number;
    try {
      newId = this.insert(text, {
        kind: old.kind,
        scope: old.scope,
        importance,
        confidence,
        pinned,
        source: old.source,
        valid_from: since,
        vector: vectors ? vectors[0]! : null,
      });
      this.link(newId, entities === null ? old.entities : entities);
      this.handle.prepare("UPDATE memories SET status = 'superseded', valid_to = ?, superseded_by = ?, pinned = 0 WHERE id = ?").run(since, newId, id);
      this.handle.exec("COMMIT");
    } catch (e) {
      this.handle.exec("ROLLBACK");
      throw e;
    }
    return { memory: this.require(newId), previous: this.require(id) };
  }

  async forget(options: {
    ids?: number[] | null;
    query?: string | null;
    mode?: "invalidate" | "purge" | "sweep";
    scope?: string | string[] | null;
    confirm?: boolean;
    threshold?: number;
    limit?: number;
  } = {}): Promise<Forgotten> {
    const mode = options.mode ?? "invalidate";
    if (!["invalidate", "purge", "sweep"].includes(mode)) {
      throw new MemoryStoreError("mode must be invalidate, purge or sweep");
    }
    const threshold = options.threshold ?? SWEEP_THRESHOLD;
    const limit = options.limit ?? 10;
    const confirm = options.confirm ?? false;
    let missing: number[] = [];
    let skipped: number[] = [];
    let memories: Memory[];
    let needs: boolean;
    if (mode === "sweep") {
      memories = this.faded(options.scope, threshold);
      needs = true;
    } else {
      const ids = options.ids ?? null;
      const query = options.query ?? null;
      if ((ids === null) === (query === null)) {
        throw new MemoryStoreError("give either ids or a query to forget, not both and not neither");
      }
      if (ids !== null) {
        let found = this.load(ids);
        const known = new Set(found.map((m) => m.id));
        missing = [...new Set(ids)].filter((i) => !known.has(i));
        if (mode === "invalidate") {
          skipped = found.filter((m) => m.status !== "active").map((m) => m.id);
          found = found.filter((m) => m.status === "active");
        }
        memories = found;
      } else {
        memories = (await this.recall(query, { scope: options.scope, hops: 0, limit, include_history: mode === "purge", touch: false })).map((h) => h.memory);
      }
      needs = mode === "purge" || query !== null;
    }
    const applied = memories.length > 0 && (confirm || !needs);
    if (applied) {
      const now = this.clock();
      const chosen = memories.map((m) => m.id);
      const marks = chosen.map(() => "?").join(",");
      this.handle.exec("BEGIN");
      try {
        if (mode === "purge") {
          this.handle.prepare(`UPDATE memories SET superseded_by = NULL WHERE superseded_by IN (${marks})`).run(...chosen);
          const del = this.handle.prepare("DELETE FROM memories_fts WHERE rowid = ?");
          for (const i of chosen) del.run(i);
          this.handle.prepare(`DELETE FROM memories WHERE id IN (${marks})`).run(...chosen);
          this.dropOrphanEntities();
        } else if (mode === "invalidate") {
          this.handle.prepare(`UPDATE memories SET status = 'invalidated', valid_to = ?, pinned = 0 WHERE id IN (${marks})`).run(now, ...chosen);
        } else {
          this.handle.prepare(`UPDATE memories SET status = 'archived' WHERE id IN (${marks})`).run(...chosen);
        }
        this.handle.exec("COMMIT");
      } catch (e) {
        this.handle.exec("ROLLBACK");
        throw e;
      }
    }
    return { mode, memories, applied, needs_confirmation: memories.length > 0 && needs && !confirm, missing, skipped };
  }

  faded(scope: string | string[] | null = null, threshold: number = SWEEP_THRESHOLD): Memory[] {
    const { where, params } = this.where({ scope });
    const rows = this.handle
      .prepare(`SELECT ${COLUMNS} FROM memories m WHERE ${where} AND m.pinned = 0`)
      .all(...params) as MemoryRow[];
    return this.hydrate(rows.filter((r) => r.importance * this.retention(r) < threshold));
  }

  sweepIfDue(intervalDays = 1.0): Memory[] {
    if (!this.auto_sweep) return [];
    const now = this.clock();
    const key = this.auto_sweep_scopes === null ? "last_sweep" : `last_sweep:${this.auto_sweep_scopes.join("|")}`;
    const row = this.handle.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value?: string } | null;
    const last = row?.value !== undefined && row?.value !== null ? Number(row.value) : null;
    if (last !== null && !isNaN(last) && now - last < intervalDays * DAY) return [];
    const doomed = this.faded(this.auto_sweep_scopes);
    if (doomed.length) {
      const marks = doomed.map(() => "?").join(",");
      this.handle.exec("BEGIN");
      try {
        this.handle
          .prepare("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
          .run(key, String(now));
        this.handle.prepare(`UPDATE memories SET status = 'archived' WHERE id IN (${marks})`).run(...doomed.map((m) => m.id));
        this.handle.exec("COMMIT");
      } catch (e) {
        this.handle.exec("ROLLBACK");
        throw e;
      }
    } else {
      this.handle
        .prepare("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(key, String(now));
    }
    return doomed;
  }

  async proposeConsolidation(options: {
    scope?: string | string[] | null;
    group_by?: "similarity" | "entity";
    min_size?: number;
    threshold?: number | null;
    limit?: number;
  } = {}): Promise<Cluster[]> {
    const groupBy = options.group_by ?? "similarity";
    if (!["similarity", "entity"].includes(groupBy)) {
      throw new MemoryStoreError("group_by must be similarity or entity");
    }
    const minSize = Math.max(2, options.min_size ?? 2);
    const limit = options.limit ?? 5;
    await this.embedPending();
    const { where, params } = this.where({ scope: options.scope });
    const rows = this.handle
      .prepare(`SELECT ${COLUMNS}, m.embedding FROM memories m WHERE ${where} AND m.pinned = 0 ORDER BY m.recorded_at DESC, m.id DESC`)
      .all(...params) as MemoryRow[];
    const clusters: Cluster[] = [];
    if (groupBy === "entity") {
      const hydrated = this.hydrate(rows);
      const byEntity = new Map<string, MemoryRow[]>();
      for (const [i, r] of rows.entries()) {
        for (const name of hydrated[i]!.entities) {
          if (!byEntity.has(name)) byEntity.set(name, []);
          byEntity.get(name)!.push(r);
        }
      }
      for (const [name, members] of byEntity) {
        if (members.length >= minSize) {
          clusters.push({ memories: this.hydrate([...members].reverse()), entities: [name], reason: `${members.length} memories about ${name}` });
        }
      }
    } else {
      const groups = new Map<string, MemoryRow[]>();
      for (const r of rows) {
        if ((groups.get(r.scope) ?? []).length < CLUSTER_POOL) {
          if (!groups.has(r.scope)) groups.set(r.scope, []);
          groups.get(r.scope)!.push(r);
        }
      }
      for (const members of groups.values()) {
        const parent = members.map((_, i) => i);
        const find = (x: number): number => {
          while (parent[x] !== x) {
            parent[x] = parent[parent[x]!]!;
            x = parent[x]!;
          }
          return x;
        };
        const vecs = members.map((r) => this.rowToVector(r));
        for (let i = 0; i < members.length; i++) {
          for (let j = i + 1; j < members.length; j++) {
            const close = vecs[i] && vecs[j]
              ? vecs[i]!.reduce((s, v, k) => s + v * vecs[j]![k]!, 0) >= (options.threshold || CLUSTER_COS)
              : jaccard(members[i]!.text, members[j]!.text) >= (options.threshold || CLUSTER_JACCARD);
            if (close) parent[find(i)] = find(j);
          }
        }
        const buckets = new Map<number, MemoryRow[]>();
        for (let i = 0; i < members.length; i++) {
          const root = find(i);
          if (!buckets.has(root)) buckets.set(root, []);
          buckets.get(root)!.push(members[i]!);
        }
        for (const bucket of buckets.values()) {
          if (bucket.length >= minSize) {
            const mems = this.hydrate([...bucket].reverse());
            const shared = mems[0]!.entities.filter((e) => mems.every((m) => m.entities.includes(e)));
            clusters.push({ memories: mems, entities: shared, reason: `${mems.length} memories that say nearly the same thing` });
          }
        }
      }
    }
    clusters.sort((a, b) => b.memories.length - a.memories.length);
    return clusters.slice(0, limit);
  }

  async commitConsolidation(sourceIds: number[], summary: string, options: { importance?: number | null } = {}): Promise<Memory> {
    const ids = [...new Set(sourceIds)];
    if (ids.length < 2) throw new MemoryStoreError("a summary needs at least two source memories");
    const normalized = summary.trim();
    if (!normalized) throw new MemoryStoreError("summary is empty");
    refuseSecrets(normalized);
    const sources = ids.map((id) => this.require(id));
    const bad = sources.filter((m) => m.status !== "active").map((m) => m.id);
    if (bad.length) throw new MemoryStoreError(`memories ${bad} are not active; only active memories can be summarised`);
    const scopes = new Set(sources.map((m) => m.scope));
    if (scopes.size > 1) throw new MemoryStoreError("the memories are in different scopes; summarise each scope on its own");
    const importance = options.importance === null || options.importance === undefined ? Math.max(...sources.map((m) => m.importance)) : checkUnit("importance", options.importance);
    const vectors = await this.embed([normalized]);
    this.handle.exec("BEGIN");
    let newId: number;
    try {
      newId = this.insert(normalized, {
        kind: "summary",
        scope: sources[0]!.scope,
        importance,
        confidence: Math.min(...sources.map((m) => m.confidence)),
        pinned: false,
        source: null,
        valid_from: this.clock(),
        vector: vectors ? vectors[0]! : null,
      });
      this.link(newId, sources.flatMap((m) => m.entities));
      const linkSources = this.handle.prepare("INSERT INTO memory_sources(summary_id, source_id) VALUES (?, ?)");
      for (const id of ids) linkSources.run(newId, id);
      const marks = ids.map(() => "?").join(",");
      this.handle.prepare(`UPDATE memories SET status = 'archived' WHERE id IN (${marks})`).run(...ids);
      this.handle.exec("COMMIT");
    } catch (e) {
      this.handle.exec("ROLLBACK");
      throw e;
    }
    return this.require(newId);
  }

  private entitySummary(entityId: number): { entity: string; aliases: string[]; memories: number } {
    const row = this.handle.prepare("SELECT name FROM entities WHERE id = ?").get(entityId) as { name: string } | null;
    const count = this.handle
      .prepare("SELECT COUNT(*) AS n FROM memory_entities WHERE entity_id = ?")
      .get(entityId) as { n: number };
    return { entity: row?.name ?? "", aliases: this.aliases(entityId), memories: count.n };
  }

  private aliases(entityId: number): string[] {
    return (this.handle.prepare("SELECT alias FROM entity_aliases WHERE entity_id = ? ORDER BY rowid").all(entityId) as { alias: string }[]).map((r) => r.alias);
  }

  addAlias(entity: string, alias: string): { entity: string; aliases: string[]; memories: number } {
    const target = this.findRequired(entity);
    if (!squash(alias)) throw new MemoryStoreError("alias is empty");
    const other = this.findEntity(alias);
    if (other && other.id !== target.id) {
      throw new MemoryStoreError(`${JSON.stringify(alias)} already names the entity ${JSON.stringify(other.name)}; use action='merge' to combine the two`);
    }
    if (!other) {
      this.handle
        .prepare("INSERT INTO entity_aliases(alias_norm, alias, entity_id) VALUES (?, ?, ?)")
        .run(squash(alias), alias.split(/\s+/).filter(Boolean).join(" "), target.id);
    }
    return this.entitySummary(target.id);
  }

  renameEntity(entity: string, newName: string): { entity: string; aliases: string[]; memories: number } {
    const target = this.findRequired(entity);
    const norm = squash(newName);
    if (!norm) throw new MemoryStoreError("new name is empty");
    const other = this.findEntity(newName);
    if (other && other.id !== target.id) {
      throw new MemoryStoreError(`${JSON.stringify(newName)} already names the entity ${JSON.stringify(other.name)}; use action='merge' to combine the two`);
    }
    const oldName = target.name;
    const oldNorm = squash(target.name);
    this.handle.exec("BEGIN");
    try {
      // renaming to one of its own aliases
      this.handle.prepare("DELETE FROM entity_aliases WHERE alias_norm = ?").run(norm);
      this.handle.prepare("UPDATE entities SET name = ?, norm = ? WHERE id = ?").run(newName.split(/\s+/).filter(Boolean).join(" "), norm, target.id);
      if (oldNorm !== norm) {
        this.handle
          .prepare("INSERT OR IGNORE INTO entity_aliases(alias_norm, alias, entity_id) VALUES (?, ?, ?)")
          .run(oldNorm, oldName, target.id);
      }
      this.handle.exec("COMMIT");
    } catch (e) {
      this.handle.exec("ROLLBACK");
      throw e;
    }
    return this.entitySummary(target.id);
  }

  mergeEntities(source: string, into: string): { entity: string; aliases: string[]; memories: number } {
    const src = this.findRequired(source);
    const dst = this.findRequired(into);
    if (src.id === dst.id) throw new MemoryStoreError("an entity cannot be merged into itself");
    this.handle.exec("BEGIN");
    try {
      this.handle
        .prepare("INSERT OR IGNORE INTO memory_entities(memory_id, entity_id) SELECT memory_id, ? FROM memory_entities WHERE entity_id = ?")
        .run(dst.id, src.id);
      this.handle.prepare("UPDATE entity_aliases SET entity_id = ? WHERE entity_id = ?").run(dst.id, src.id);
      // its links go with it (cascade)
      this.handle.prepare("DELETE FROM entities WHERE id = ?").run(src.id);
      this.handle
        .prepare("INSERT OR IGNORE INTO entity_aliases(alias_norm, alias, entity_id) VALUES (?, ?, ?)")
        .run(squash(src.name), src.name, dst.id);
      this.handle.exec("COMMIT");
    } catch (e) {
      this.handle.exec("ROLLBACK");
      throw e;
    }
    return this.entitySummary(dst.id);
  }

  private findRequired(entity: string): { id: number; name: string } {
    const found = this.findEntity(entity);
    if (!found) throw new MemoryStoreError(`entity ${JSON.stringify(entity)} not found; memory_explore without an entity lists the known ones`);
    return found;
  }

  export(includeHistory = true): Record<string, unknown> {
    const where = includeHistory ? "1" : "m.status = 'active'";
    const rows = this.handle.prepare(`SELECT ${COLUMNS} FROM memories m WHERE ${where} ORDER BY m.id`).all() as MemoryRow[];
    const kept = new Set(rows.map((r) => r.id));
    const links = new Map<number, number[]>();
    const linkRows = this.handle
      .prepare("SELECT entity_id, memory_id FROM memory_entities ORDER BY entity_id, memory_id")
      .all() as { entity_id: number; memory_id: number }[];
    for (const link of linkRows) {
      if (kept.has(link.memory_id)) {
        if (!links.has(link.entity_id)) links.set(link.entity_id, []);
        links.get(link.entity_id)!.push(link.memory_id);
      }
    }
    const entityRows = this.handle.prepare("SELECT id, name FROM entities ORDER BY id").all() as { id: number; name: string }[];
    const entities = entityRows
      .filter((e) => links.get(e.id))
      .map((e) => ({ name: e.name, aliases: this.aliases(e.id), memories: links.get(e.id)! }));
    const sourceRows = this.handle
      .prepare("SELECT summary_id, source_id FROM memory_sources ORDER BY summary_id, source_id")
      .all() as { summary_id: number; source_id: number }[];
    const sources = sourceRows
      .filter((r) => kept.has(r.summary_id) && kept.has(r.source_id))
      .map((r) => ({ summary: r.summary_id, source: r.source_id }));
    return {
      version: 1,
      exported_at: iso(this.clock()),
      memories: this.hydrate(rows).map(memoryToDict),
      entities,
      sources,
    };
  }

  exportToFile(target: string, includeHistory = true): number {
    const resolved = path.resolve(target);
    if (fs.existsSync(resolved)) {
      throw new MemoryStoreError(`${resolved} exists; choose a new file name (nothing is overwritten)`);
    }
    const data = this.export(includeHistory);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const fd = fs.openSync(resolved, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(data, null, 2), "utf-8");
    } finally {
      fs.closeSync(fd);
    }
    return (data.memories as unknown[]).length;
  }

  explore(entity: string | null = null, options: { depth?: number; include_history?: boolean; limit?: number; scope?: string | string[] | null } = {}): Record<string, unknown> | null {
    const depth = options.depth ?? 1;
    const includeHistory = options.include_history ?? false;
    const limit = options.limit ?? 20;
    const scope = options.scope ?? null;
    const active = this.where({ scope });
    const all = this.where({ scope, include_history: true });
    if (entity === null || entity === undefined) {
      const count = (column: string, onlyActive: boolean): Record<string, number> => {
        const { where, params } = onlyActive ? active : all;
        const rows = this.handle.prepare(`SELECT m.${column} AS key, COUNT(*) AS n FROM memories m WHERE ${where} GROUP BY m.${column} ORDER BY m.${column}`).all(...params) as { key: string; n: number }[];
        return Object.fromEntries(rows.map((r) => [r.key, r.n]));
      };
      const top = this.handle
        .prepare(`SELECT e.name AS name, COUNT(*) AS n FROM entities e JOIN memory_entities me ON me.entity_id = e.id JOIN memories m ON m.id = me.memory_id WHERE ${active.where} GROUP BY e.id ORDER BY n DESC, e.name LIMIT ?`)
        .all(...active.params, limit) as { name: string; n: number }[];
      const pinnedRow = this.handle
        .prepare(`SELECT COUNT(*) AS n FROM memories m WHERE ${active.where} AND m.pinned = 1`)
        .get(...active.params) as { n: number };
      const entitiesRow = this.handle
        .prepare(`SELECT COUNT(DISTINCT me.entity_id) AS n FROM memory_entities me JOIN memories m ON m.id = me.memory_id WHERE ${all.where}`)
        .get(...all.params) as { n: number };
      return {
        counts: { status: count("status", false), kind: count("kind", true), scope: count("scope", true) },
        pinned: pinnedRow.n,
        entities: entitiesRow.n,
        faded: this.faded(scope).length,
        top_entities: top.map((r) => ({ name: r.name, memories: r.n })),
      };
    }
    const row = this.findEntity(entity);
    if (!row) return null;
    const { where, params } = includeHistory ? all : active;
    const ids = (this.handle
      .prepare(`SELECT m.id AS id FROM memories m JOIN memory_entities me ON me.memory_id = m.id WHERE me.entity_id = ? AND ${where} ORDER BY m.valid_from, m.id LIMIT ?`)
      .all(row.id, ...params, limit) as { id: number }[]).map((r) => r.id);
    if (!ids.length) return null;
    const seen = new Set([row.id]);
    let frontier = [row.id];
    const related: { name: string; shared: number; depth: number }[] = [];
    for (let step = 1; step <= Math.max(1, depth); step++) {
      if (!frontier.length) break;
      const placeholders = frontier.map(() => "?").join(",");
      const found = this.handle
        .prepare(
          `SELECT e.id AS id, e.name AS name, COUNT(DISTINCT a.memory_id) AS shared FROM memory_entities a JOIN memories m ON m.id = a.memory_id AND m.status = 'active' ` +
          `JOIN memory_entities b ON b.memory_id = a.memory_id JOIN entities e ON e.id = b.entity_id ` +
          `WHERE a.entity_id IN (${placeholders}) AND ${active.where} GROUP BY e.id ORDER BY shared DESC, e.name`,
        )
        .all(...frontier, ...active.params) as { id: number; name: string; shared: number }[];
      frontier = [];
      for (const f of found) {
        if (!seen.has(f.id)) {
          seen.add(f.id);
          frontier.push(f.id);
          related.push({ name: f.name, shared: f.shared, depth: step });
        }
      }
    }
    return { entity: row.name, aliases: this.aliases(row.id), memories: this.load(ids), related };
  }
}
