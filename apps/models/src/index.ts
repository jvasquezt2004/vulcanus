#!/usr/bin/env bun
/** vulcanus-models: the local model tools, as an MCP server (no arguments) or a command line.
 *
 *   vulcanus-models                     serve MCP over stdio (what the gateway spawns)
 *   vulcanus-models list                the tools
 *   vulcanus-models <tool> --help       a tool's arguments
 *   vulcanus-models <tool> --flag ...   run one tool, JSON on stdout
 *   vulcanus-models catalog [--file F]  the static catalog the gateway boots from
 *   vulcanus-models redact-texts        JSON {"texts": [...]} on stdin → redacted texts with shared
 *                                       placeholders (memory_recall(redact=true); see redact-texts.ts)
 *
 * The server id is `vulcanus` (the capability id): behind a gateway, agents see `vulcanus__transcribe_audio`...
 */
import * as fs from "node:fs";
import { z } from "zod";
import { defineTool, runCli, textResult, type CliTool } from "vulcanus-kit";
import { DirectServer } from "vulcanus-kit/direct-server";
import pkg from "../package.json" with { type: "json" };
import { INSTRUCTIONS, pool, TOOLS, type ModelTool } from "./tools.ts";
import { platformSupported, unsupportedPlatformMessage } from "./config.ts";
import { redactTexts, type Redaction } from "./redact-texts.ts";

export const SERVER_ID = "vulcanus";
const BIN = "vulcanus-models";

function failure(tool: string, error: unknown) {
  return textResult(`${tool} failed: ${error instanceof Error ? error.message : String(error)}`, true);
}

export function buildServer(tools: ModelTool[] = TOOLS): DirectServer {
  const server = new DirectServer({
    name: SERVER_ID,
    version: pkg.version,
    instructions: INSTRUCTIONS,
    close: () => pool.stopAll(),
  });
  for (const tool of tools) {
    server.register(
      defineTool({
        name: tool.name,
        description: tool.description,
        schema: tool.args,
        output: tool.result,
        async run(args, ctx) {
          try {
            const result = await tool.run(args, ctx);
            // The Python toolkit's shape: the JSON as text for older clients, plus structured content.
            return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
          } catch (error) {
            return failure(tool.name, error);
          }
        },
      }),
    );
  }
  return server;
}

/** The static catalog the Bun gateway boots from: exactly the tools `tools/list` serves (plain names,
 *  `usesCatalog: false`), so the gateway calls them directly and agents see `vulcanus__<tool>`; the
 *  Python gateway, which discovers the server live, ends up with the same names. */
export function catalogDocument(tools: ModelTool[] = TOOLS) {
  return {
    version: 1 as const,
    usesCatalog: false as const,
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: z.toJSONSchema(tool.args, { io: "input" }) as Record<string, unknown>,
      outputSchema: z.toJSONSchema(tool.result) as Record<string, unknown>,
    })),
  };
}

function catalogCommand(argv: string[]): number {
  const at = argv.findIndex((a) => a === "--file" || a.startsWith("--file="));
  const file = at < 0 ? null : argv[at]!.includes("=") ? argv[at]!.slice("--file=".length) : argv[at + 1];
  if (at >= 0 && !file) {
    console.error(`${BIN}: error: argument --file: expected one argument`);
    return 2;
  }
  const text = JSON.stringify(catalogDocument());
  if (file) fs.writeFileSync(file, text + "\n");
  else console.log(text);
  return 0;
}

async function redactTextsCommand(): Promise<number> {
  const ctx = { progress: () => {}, signal: new AbortController().signal };
  try {
    let input: unknown;
    try {
      input = JSON.parse(await Bun.stdin.text());
    } catch (error) {
      console.error(`${BIN}: redact-texts: stdin is not JSON: ${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
    if (!platformSupported()) throw new Error(unsupportedPlatformMessage());
    const result = await redactTexts(input, (text, minConfidence) =>
      pool.call<Redaction>("redact", "redact", { text, minConfidence, labels: null }, ctx),
    );
    console.log(JSON.stringify(result));
    return 0;
  } catch (error) {
    console.error(`redact-texts failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    pool.stopAll();
  }
}

export async function main(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv[0] === "serve") {
    const server = buildServer();
    await server.start();
    const stop = () => {
      pool.stopAll();
      process.exit(0);
    };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
    process.stdin.on("end", () => pool.stopAll());
    return -1; // keep serving
  }
  if (argv[0] === "catalog") return catalogCommand(argv.slice(1));
  if (argv[0] === "redact-texts") return await redactTextsCommand();
  const cliTools: CliTool<any, any>[] = TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    argsSchema: tool.args,
    resultSchema: tool.result,
    run: (args) => tool.run(args, { progress: (done, total, message) => message && console.error(message), signal: new AbortController().signal }),
  }));
  try {
    return await runCli(BIN, cliTools, {}, argv);
  } finally {
    pool.stopAll();
  }
}

if (import.meta.main) {
  const code = await main(process.argv.slice(2));
  if (code >= 0) process.exit(code);
}
