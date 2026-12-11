/** The `meta` table: open, get and set the small durable facts that outlive one session.
 *
 * Ported from the meta-table usage in the retired Python memory-mcp (store.py). Stateful apps that
 * keep their own single connection use `ensureMeta` + `readMetaValue` / `writeMetaValue`;
 * `openMeta` exists for standalone callers that own the file.
 */
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";

export function openMeta(file: string): Database {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.exec("PRAGMA foreign_keys = ON");
  ensureMeta(db);
  return db;
}

export function ensureMeta(db: Database): void {
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
}

export function readMetaValue(db: Database, key: string): string | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value?: unknown } | null;
  return typeof row?.value === "string" ? row.value : null;
}

export function writeMetaValue(db: Database, key: string, value: string): void {
  db.prepare(
    "INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}
