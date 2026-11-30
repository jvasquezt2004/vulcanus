/** Entry point: argv → startup-context pass or stdio MCP server.
 *
 * Mirrors apps/memory-mcp/src/memory_mcp/main.py — same flags, same startup-context semantics,
 * same defaults. The server is direct (never routed) and keeps its exact 7-tool contract.
 */
import { runStartupContext } from "vulcanus-kit";
import { DirectServer } from "vulcanus-kit/direct-server";
import { defaultPath, MemoryStore } from "./store";
import { MiniLmEmbedder } from "./embedder";
import { projectScope } from "./project";
import { coreBlock, instructions, PROTOCOL } from "./protocol";
import { rememberTool } from "./tools/remember";
import { recallTool } from "./tools/recall";
import { updateTool } from "./tools/update";
import { forgetTool } from "./tools/forget";
import { consolidateTool } from "./tools/consolidate";
import { exploreTool } from "./tools/explore";
import { entityTool } from "./tools/entity";
import { withDeterministicRedaction } from "./redact";

export interface CliArgs {
  memory_db: string;
  no_embeddings: boolean;
  core_chars: number;
  auto_sweep: boolean;
  project: string | null;
  project_scope: string | null;
  startup_context: boolean;
}

const USAGE = `vulcanus-memory — long-term memory for coding agents (MCP stdio server)

Usage:
  vulcanus-memory [options]

Options:
  --memory-db <file>  SQLite memory file (env VULCANUS_MEMORY_DB; default ~/.local/share/vulcanus/memory.db)
  --no-embeddings     Search by keywords only (no embedding model download)
  --core-chars <n>    Maximum characters of core memories in instructions (0 = none; default 1500)
  --auto-sweep        Archive faded memories automatically once a day
  --project <dir>     Project folder; repository identity is shared across its worktrees
  --project-scope <scope>  Explicit project scope override, e.g. project:legacy-name
  --startup-context   Print bounded scoped past memory and exit without starting MCP
  -h, --help        Show this
`;

export function parseArgs(argv: string[]): CliArgs {
  const args = argv.slice(2);
  let memoryDb = process.env.VULCANUS_MEMORY_DB ?? defaultPath();
  let noEmbeddings = false;
  let coreChars = 1500;
  let autoSweep = false;
  let project: string | null = null;
  let projectScopeArg: string | null = null;
  let startupContext = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(USAGE);
      process.exit(0);
    } else if (arg === "--memory-db") {
      const v = args[++i];
      if (!v) throw new Error("--memory-db requires a value");
      memoryDb = v;
    } else if (arg.startsWith("--memory-db=")) {
      memoryDb = arg.slice("--memory-db=".length);
    } else if (arg === "--no-embeddings") {
      noEmbeddings = true;
    } else if (arg === "--core-chars") {
      const v = args[++i];
      if (!v) throw new Error("--core-chars requires a value");
      coreChars = Number(v);
      if (!Number.isInteger(coreChars) || coreChars < 0) throw new Error(`--core-chars must be a non-negative integer`);
    } else if (arg.startsWith("--core-chars=")) {
      const v = arg.slice("--core-chars=".length);
      coreChars = Number(v);
      if (!Number.isInteger(coreChars) || coreChars < 0) throw new Error(`--core-chars must be a non-negative integer`);
    } else if (arg === "--auto-sweep") {
      autoSweep = true;
    } else if (arg === "--project") {
      const v = args[++i];
      if (!v) throw new Error("--project requires a value");
      project = v;
    } else if (arg.startsWith("--project=")) {
      project = arg.slice("--project=".length);
    } else if (arg === "--project-scope") {
      const v = args[++i];
      if (!v) throw new Error("--project-scope requires a value");
      projectScopeArg = v;
    } else if (arg.startsWith("--project-scope=")) {
      projectScopeArg = arg.slice("--project-scope=".length);
    } else if (arg === "--startup-context") {
      startupContext = true;
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return { memory_db: memoryDb, no_embeddings: noEmbeddings, core_chars: coreChars, auto_sweep: autoSweep, project, project_scope: projectScopeArg, startup_context: startupContext };
}

export interface MemoryServerOptions {
  db: string;
  scope: string | null;
  useEmbeddings: boolean;
  autoSweep: boolean;
  coreChars: number;
}

export function buildServer(options: MemoryServerOptions) {
  const scopes = options.scope && options.scope !== "user" ? ["user", options.scope] : ["user"];
  const store = new MemoryStore(options.db, options.useEmbeddings ? new MiniLmEmbedder() : null, () => Date.now() / 1000, options.autoSweep);
  store.auto_sweep_scopes = scopes;

  const scopeInfo = options.scope
    ? `Current project scope: ${options.scope}. Default saves use this scope; use scope='user' for facts and preferences applicable across projects.`
    : "No project configured; default saves and reads use scope='user'.";

  const startup = options.coreChars ? store.startupMemories(scopes) : [];
  const server = new DirectServer({
    name: "memory-mcp",
    version: "0.2.0",
    instructions: instructions(scopeInfo, startup, options.coreChars),
    prompts: [
      {
        name: "memory_protocol",
        description: "How to use the long-term memory tools: when to recall, what to save, how to handle changes, secrets and deletion",
        get: () => ({ description: "Memory protocol", messages: [{ role: "user", content: { type: "text", text: PROTOCOL } }] }),
      },
    ],
    close: () => store.close(),
  });
  server.register(rememberTool(store, scopes, options.scope));
  server.register(recallTool(store, scopes, (text) => withDeterministicRedaction(text, process.env.VULCANUS_REDACT_CMD)));
  server.register(updateTool(store));
  server.register(forgetTool(store, scopes));
  server.register(consolidateTool(store, scopes));
  server.register(exploreTool(store, scopes));
  server.register(entityTool(store));
  return { server, store, scopes };
}

export async function main(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  if (args.project_scope !== null && (args.project_scope.trim() === "" || args.project_scope.trim() === "user")) {
    throw new Error("--project-scope must be a non-empty project scope other than user");
  }
  const scope = args.project_scope?.trim() ?? (args.project ? projectScope(args.project) : null);

  if (args.startup_context) {
    const scopes = scope && scope !== "user" ? ["user", scope] : ["user"];
    const store = new MemoryStore(args.memory_db, null);
    try {
      await runStartupContext({
        block: async () => {
          return coreBlock(store.startupMemories(scopes), Math.max(0, args.core_chars));
        },
      });
    } finally {
      store.close();
    }
    return;
  }

  const { server } = buildServer({
    db: args.memory_db,
    scope,
    useEmbeddings: !args.no_embeddings,
    autoSweep: args.auto_sweep,
    coreChars: args.core_chars,
  });
  server.start();
}

const isMainModule = process.argv[1] && (/\/src\/index\.ts$/.test(process.argv[1]) || /\/dist\/index\.js$/.test(process.argv[1]));
if (isMainModule) {
  main(process.argv).catch((e) => {
    console.error(`[vulcanus-memory] ${e.message ?? e}`);
    process.exit(1);
  });
}
