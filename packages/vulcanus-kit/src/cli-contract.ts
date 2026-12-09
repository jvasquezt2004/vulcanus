/** runCli: the full Python `run_cli` port — the CLI contract every Bun capability shares.
 *
 * `<name> list` prints the tools, `<name> <command> --help` the arguments, `<name> <tool> --flags`
 * runs one tool, `<name> catalog` emits the static catalog envelope. Exit 0 on success, 1 on a tool
 * failure, 2 on arguments called wrongly.
 */
import { z } from "zod";
import * as fs from "node:fs";
import { Catalog } from "./catalog.ts";
import { listTable, firstSentence, catalogEnvelope } from "./cli-output.ts";
import { parseToolArgs, summarizeFields, CliUsageError, HelpRequested } from "./cli-parser.ts";
import type { Commands } from "./cli-command.ts";

export interface CliTool<TArgs = Record<string, unknown>, TOut = Record<string, unknown>> {
  name: string;
  description: string;
  argsSchema: z.ZodType;
  resultSchema?: z.ZodType;
  run(args: TArgs): TOut | Promise<TOut>;
}

function problems(tool: string, error: z.ZodError): string {
  const clauses = error.issues.map((issue) => {
    const loc = issue.path.map(String).join(".") || "arguments";
    return `${loc}: ${issue.message}`;
  });
  return `Invalid arguments for ${tool}: ${clauses.join("; ")}`;
}

/** Python's repr for a short string. */
function pythonRepr(text: string): string {
  if (text.includes("'")) return `"${text}"`;
  return `'${text}'`;
}

function catalogDocument(name: string, tools: CliTool<any, any>[]) {
  const definitions = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: z.toJSONSchema(tool.argsSchema, { io: "input" }) as Record<string, unknown>,
    ...(tool.resultSchema ? { outputSchema: z.toJSONSchema(tool.resultSchema) as Record<string, unknown> } : {}),
  }));
  const catalog = new Catalog([{ name, instructions: null, tools: definitions }]);
  const exposed = catalog.entries.map((entry) => entry.exposed());
  return catalogEnvelope(exposed);
}

function catalogCommand(name: string, tools: CliTool<any, any>[], argv: string[]): number {
  let file: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--file") {
      const next = argv[i + 1];
      if (!next) {
        console.error(`${name}: error: argument --file: expected one argument`);
        return 2;
      }
      file = next;
      i += 1;
    } else if (arg.startsWith("--file=")) {
      file = arg.slice("--file=".length);
    } else if (arg === "-h" || arg === "--help") {
      console.error(`usage: ${name} catalog [--file PATH]\n\nEmit this server's tool catalog as JSON (the same document the mcp-toolkit://catalog resource serves).`);
      return 0;
    } else {
      console.error(`${name}: unknown argument ${JSON.stringify(arg)}`);
      return 2;
    }
  }
  const text = JSON.stringify(catalogDocument(name, tools));
  if (file) {
    fs.writeFileSync(file, text + "\n");
  } else {
    console.log(text);
  }
  return 0;
}

/** Print `Usage: ...` and return 0 — Python's no-args path. */
function noArgsHelp(name: string): number {
  console.log(`Usage: ${name} <command> [arguments]\n\n${name} list\n${name} <command> --help`);
  return 0;
}

export async function runCli(name: string, tools: CliTool<any, any>[], commands: Commands, argv: string[]): Promise<number> {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
    return noArgsHelp(name);
  }
  const command = argv[0]!;
  const rest = argv.slice(1);

  if (command === "catalog") return catalogCommand(name, tools, rest);
  if (command === "list") {
    const rows: [string, string][] = [
      ...tools.map((tool): [string, string] => [tool.name, firstSentence(tool.description)]),
      ...Object.entries(commands).map(([cmd, cmdDef]): [string, string] => [cmd, cmdDef.description]),
    ];
    console.log(listTable(rows));
    console.error(`\nArguments of a tool: ${name} <tool> --help`);
    return 0;
  }
  if (command in commands) {
    const extra = commands[command]!;
    return (await extra.run(rest)) || 0;
  }
  if (!byName.has(command)) {
    console.error(`${name}: unknown command ${pythonRepr(command)}. Run \`${name} list\` to see the tools.`);
    return 2;
  }

  const tool = byName.get(command)!;
  const flags = summarizeFields(tool.argsSchema as z.ZodObject);
  const prog = `${name} ${command}`;
  let parsed;
  try {
    parsed = parseToolArgs(prog, tool.description, flags, rest);
  } catch (error) {
    if (error instanceof HelpRequested) {
      console.log(error.usage);
      return 0;
    }
    if (error instanceof CliUsageError) {
      console.error(error.usage);
      console.error(error.message);
      return 2;
    }
    throw error;
  }

  let arguments_: Record<string, unknown>;
  try {
    const parsedJson: unknown = JSON.parse(parsed.json ?? "{}");
    if (typeof parsedJson !== "object" || parsedJson === null || Array.isArray(parsedJson)) {
      console.error(`${name}: --json is not valid: it must be an object`);
      return 2;
    }
    arguments_ = parsedJson as Record<string, unknown>;
  } catch (error) {
    console.error(`${name}: --json is not valid: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  const payload = { ...arguments_, ...parsed.flags };
  const validation = (tool.argsSchema as z.ZodObject).safeParse(payload);
  if (!validation.success) {
    console.error(problems(command, validation.error));
    return 2;
  }
  try {
    const result = await tool.run(validation.data as Record<string, unknown>);
    console.log(JSON.stringify(result));
    return 0;
  } catch (error) {
    console.error(`${command} failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
