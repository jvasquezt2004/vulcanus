/** Entry point: load the config, connect or load static catalogs, then serve the gateway to agents.
 *
 * Mirrors `mcp-gateway --config <file>` from packages/mcp-toolkit. No CLI sub-commands: the gateway is a
 * server, not a tool.
 */
import { Gateway } from "./gateway.ts";
import { Downstream } from "./downstream.ts";
import { startServer } from "./server.ts";
import { loadServers, defaultCacheDir, readCatalogCache, writeCatalogCache } from "vulcanus-kit";
import type { ServerConfig } from "vulcanus-kit";

export interface CliArgs {
  config: string;
  mode: "both" | "dynamic" | "proxy";
  topK: number;
  maxLoaded: number;
  useEmbeddings: boolean;
  cacheDir: string | null;
  modelsDir: string | null;
}

const DEFAULT_MAX_LOADED = 30;
const DEFAULT_TOP_K = 5;

const USAGE = `vulcanus-gateway — searchable MCP gateway (Bun/TypeScript port of mcp-gateway)

Usage:
  vulcanus-gateway [--config <file>] [options]

Options:
  --config <file>   Gateway config file (default: $MCP_LAZY_CONFIG)
  --mode <mode>     How tools are exposed: both | dynamic | proxy (default: both)
  --top-k <n>       How many tools search_tools returns by default (default: 5)
  --max-loaded <n>  Max tools kept in the legacy in-window list (default: 30)
  --no-embeddings   Do not embed query and tool text (BM25 only)
  --cache-dir <dir> Where to write/read the catalog cache (default: $XDG_DATA_HOME/vulcanus/cache)
  --models-dir <dir> Where to cache the embedding model (default: $VULCANUS_CACHE_DIR, else <xdg>/vulcanus/models)
  -h, --help        Show this
`;

export function parseArgs(argv: string[]): CliArgs {
  const args = argv.slice(2);
  let config = process.env.MCP_LAZY_CONFIG ?? null;
  let mode: CliArgs["mode"] = "both";
  let topK = DEFAULT_TOP_K;
  let maxLoaded = DEFAULT_MAX_LOADED;
  let useEmbeddings = true;
  let cacheDir: string | null = null;
  let modelsDir: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(USAGE);
      process.exit(0);
    } else if (arg === "--config") {
      const value = args[++i];
      if (!value) throw new Error("--config requires a value");
      config = value;
    } else if (arg.startsWith("--config=")) {
      config = arg.slice("--config=".length);
    } else if (arg === "--mode") {
      const value = args[++i];
      if (!value) throw new Error("--mode requires a value (both|dynamic|proxy)");
      if (value !== "both" && value !== "dynamic" && value !== "proxy") throw new Error(`unknown mode ${value}`);
      mode = value;
    } else if (arg.startsWith("--mode=")) {
      const value = arg.slice("--mode=".length);
      if (value !== "both" && value !== "dynamic" && value !== "proxy") throw new Error(`unknown mode ${value}`);
      mode = value;
    } else if (arg === "--top-k") {
      const value = args[++i];
      if (!value) throw new Error("--top-k requires a value");
      topK = Number(value);
      if (!Number.isFinite(topK) || topK < 1) throw new Error(`--top-k must be a positive integer, got ${value}`);
    } else if (arg.startsWith("--top-k=")) {
      const value = arg.slice("--top-k=".length);
      topK = Number(value);
      if (!Number.isFinite(topK) || topK < 1) throw new Error(`--top-k must be a positive integer, got ${value}`);
    } else if (arg === "--max-loaded") {
      const value = args[++i];
      if (!value) throw new Error("--max-loaded requires a value");
      maxLoaded = Number(value);
      if (!Number.isFinite(maxLoaded) || maxLoaded < 1) throw new Error(`--max-loaded must be a positive integer, got ${value}`);
    } else if (arg.startsWith("--max-loaded=")) {
      const value = arg.slice("--max-loaded=".length);
      maxLoaded = Number(value);
      if (!Number.isFinite(maxLoaded) || maxLoaded < 1) throw new Error(`--max-loaded must be a positive integer, got ${value}`);
    } else if (arg === "--no-embeddings") {
      useEmbeddings = false;
    } else if (arg === "--cache-dir") {
      const value = args[++i];
      if (!value) throw new Error("--cache-dir requires a value");
      cacheDir = value;
    } else if (arg.startsWith("--cache-dir=")) {
      cacheDir = arg.slice("--cache-dir=".length);
    } else if (arg === "--models-dir") {
      const value = args[++i];
      if (!value) throw new Error("--models-dir requires a value");
      modelsDir = value;
    } else if (arg.startsWith("--models-dir=")) {
      modelsDir = arg.slice("--models-dir=".length);
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }

  if (!config) throw new Error("--config <file> is required (or set $MCP_LAZY_CONFIG)");
  return {
    config,
    mode,
    topK,
    maxLoaded,
    useEmbeddings,
    cacheDir: cacheDir ?? defaultCacheDir(),
    modelsDir,
  };
}

async function connectOne(
  cfg: ServerConfig,
  gatewayRef: { gateway?: Gateway },
  cacheDir: string | null,
): Promise<Downstream | null> {
  const downstream = new Downstream(cfg, {
    onChange: () => {
      if (gatewayRef.gateway) void gatewayRef.gateway.handleDownstreamChange(downstream);
    },
    log: (message) => console.error(`[vulcanus-gateway] ${message}`),
  });
  if (await downstream.loadStatic()) return downstream;
  if (cacheDir) {
    const cached = await readCatalogCache(cacheDir, cfg);
    if (cached && downstream.applyCache(cached)) return downstream;
  }
  if (!(await downstream.connect())) return null;
  if (cacheDir) void writeCatalogCache(cacheDir, cfg, downstream.asStaticCatalog());
  return downstream;
}

export async function main(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  const servers = await loadServers(args.config);
  if (!servers.length) throw new Error(`mcp servers config ${args.config} did not load any enabled servers`);

  // Connect the servers with no static catalog in parallel; known-bad servers never take the rest down.
  const gatewayRef: { gateway?: Gateway } = {};
  const downstreams = await Promise.all(servers.map((cfg) => connectOne(cfg, gatewayRef, args.cacheDir)));
  const connected = downstreams.filter((d): d is Downstream => d !== null);

  const gateway = new Gateway(
    {
      mode: args.mode,
      topK: args.topK,
      maxLoaded: args.maxLoaded,
      useEmbeddings: args.useEmbeddings,
      deps: args.useEmbeddings
        ? {
            // Lazy import: the embedding stack (hundreds of MB) never loads for BM25-only runs,
            // and only warms up in the background after the agent asks for a search.
            loadEmbedder: async () => {
              const { loadEmbedder } = await import("vulcanus-ort");
              return loadEmbedder({ cacheDir: args.modelsDir ?? undefined });
            },
          }
        : undefined,
      log: (message) => console.error(`[vulcanus-gateway] ${message}`),
    },
    connected,
  );
  gatewayRef.gateway = gateway;

  console.error(`vulcanus-gateway: ${gateway.catalogEntry.entries.length} tools from ${connected.length} server(s), mode ${args.mode}`);

  startServer(gateway, { name: "vulcanus-gateway" });
}

const isMainModule = process.argv[1] && (/\/src\/main\.ts$/.test(process.argv[1]) || /\/index\.ts$/.test(process.argv[1]) || /\/dist\/index\.js$/.test(process.argv[1]));
if (isMainModule) {
  main(process.argv).catch((e) => {
    console.error(`[vulcanus-gateway] ${e.message ?? e}`);
    process.exit(1);
  });
}
