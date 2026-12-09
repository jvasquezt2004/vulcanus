/** Disk cache: the last-known catalog for an uncached server, read at startup.
 *
 * First launch connects a server, reads its catalog and stores the snapshot. A later launch with the
 * same command reads the snapshot instead of spawning a process. The cache is a best-effort freshness
 * win, not a correctness guarantee: the Python gateway and the live-connect path remain the fallback.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ServerConfig } from "./config.ts";
import type { StaticCatalog } from "./static-catalog.ts";

const TTL_MS = 60 * 60 * 1000; // one hour

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/** The cache key for a server config: everything that identifies the child process. */
export function serverId(config: ServerConfig): string {
  return hash(
    [config.command ?? "", config.args.join("\0"), config.url ?? "", JSON.stringify(config.env)].join("\n"),
  );
}

/** Default cache directory: $XDG_DATA_HOME/vulcanus/cache (or ~/.local/share/vulcanus/cache). */
export function defaultCacheDir(): string {
  const xdg = process.env.XDG_DATA_HOME;
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  if (xdg) return join(xdg, "vulcanus", "cache");
  if (home) return join(home, ".local", "share", "vulcanus", "cache");
  return join(".", ".vulcanus-cache");
}

function cachePath(dir: string, id: string): string {
  return join(dir, "catalogs", `${id}.json`);
}

export async function readCatalogCache(dir: string, config: ServerConfig): Promise<StaticCatalog | null> {
  try {
    const path = cachePath(dir, serverId(config));
    const [raw, info] = await Promise.all([readFile(path, "utf-8"), stat(path)]);
    if (Date.now() - info.mtimeMs >= TTL_MS) return null;
    const parsed = JSON.parse(raw) as StaticCatalog;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.tools)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function writeCatalogCache(dir: string, config: ServerConfig, catalog: StaticCatalog): Promise<void> {
  try {
    await mkdir(join(dir, "catalogs"), { recursive: true });
    await writeFile(cachePath(dir, serverId(config)), JSON.stringify(catalog));
  } catch {
    // A missing cache is never fatal — the live-connect path refills it.
  }
}
