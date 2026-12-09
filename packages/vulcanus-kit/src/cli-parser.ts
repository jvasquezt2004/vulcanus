/** The flag parser, mirroring Python's `parser()` semantics:
 *
 * one `--<flag>` per tool argument, `--json` for the whole object (flags take precedence),
 * `BooleanOptionalAction` booleans (`--flag` / `--no-flag`), `nargs +` list-valued flags,
 * `--help` text with `default:` / `required` annotations. Values stay text: the zod schema
 * coerces and validates, exactly like the pydantic model would.
 */
import { z } from "zod";

export type FlagKind = "bool" | "list" | "value";

/** What a text value becomes before validation: pydantic's lax mode, which the Python CLI relied on. */
export type Scalar = "number" | "text";

export interface Flag {
  name: string;
  flag: string;
  kind: FlagKind;
  required: boolean;
  defaultValue: unknown;
  description: string;
  /** The value's (or, for a list, each item's) scalar type. */
  scalar?: Scalar;
  /** Accepts null: the text `null` or `none` means null. */
  nullable?: boolean;
}

/** An argument problem; the caller prints the usage and exits 2. */
export class CliUsageError extends Error {
  readonly usage: string;
  constructor(usage: string, message: string) {
    super(message);
    this.name = "CliUsageError";
    this.usage = usage;
  }
}

/** Throw to request the help print; the caller prints the help and exits 0. */
export class HelpRequested extends Error {
  constructor(public readonly usage: string) {
    super("--help");
    this.name = "HelpRequested";
  }
}

function flagKind(schema: z.ZodType): FlagKind {
  if (schema instanceof z.ZodBoolean) return "bool";
  if (schema instanceof z.ZodArray) return "list";
  return "value";
}

/** Strip `.default()` / `.optional()` / `.nullable()` wrappers to the inner schema. */
function unwrap(schema: z.ZodType): z.ZodType {
  let current = schema;
  while (current instanceof z.ZodDefault || current instanceof z.ZodOptional || current instanceof z.ZodNullable) {
    const inner = current._def?.innerType as z.ZodType | undefined;
    if (!inner) break;
    current = inner;
  }
  return current;
}

function defaultValueOf(schema: z.ZodType): unknown {
  if (schema instanceof z.ZodDefault) return schema._def?.defaultValue;
  return undefined;
}

/** The first description from the outside in: `.default(3).describe(...)` and `.describe(...).default(3)` both count. */
function descriptionOf(schema: z.ZodType): string {
  let current: z.ZodType | undefined = schema;
  while (current) {
    const description = (current as { description?: string }).description;
    if (description) return description;
    if (!(current instanceof z.ZodDefault || current instanceof z.ZodOptional || current instanceof z.ZodNullable)) break;
    current = current._def?.innerType as z.ZodType | undefined;
  }
  return "";
}

function scalarOf(schema: z.ZodType): Scalar {
  const inner = unwrap(schema);
  return inner instanceof z.ZodNumber ? "number" : "text";
}

function isNullable(schema: z.ZodType): boolean {
  let current: z.ZodType | undefined = schema;
  while (current instanceof z.ZodDefault || current instanceof z.ZodOptional || current instanceof z.ZodNullable) {
    if (current instanceof z.ZodNullable) return true;
    current = current._def?.innerType as z.ZodType | undefined;
  }
  return false;
}

/** One entry per field of the object schema, in declaration order. */
export function summarizeFields(schema: z.ZodObject): Flag[] {
  const flags: Flag[] = [];
  for (const [name, field] of Object.entries(schema.shape)) {
    const inner = unwrap(field as z.ZodType);
    const kind = flagKind(inner);
    flags.push({
      name,
      flag: "--" + name.replace(/_/g, "-"),
      kind,
      required: !(field as z.ZodType).isOptional(),
      defaultValue: defaultValueOf(field as z.ZodType),
      description: descriptionOf(field as z.ZodType),
      scalar: kind === "list" ? scalarOf((inner as z.ZodArray).element as z.ZodType) : scalarOf(inner),
      nullable: isNullable(field as z.ZodType),
    });
  }
  return flags;
}

/** Text from the command line → the value the schema validates: numbers parsed, `null`/`none` for a nullable flag.
 *  Text that does not parse is passed through unchanged, so the schema reports it. */
export function coerceFlagValue(flag: Flag, text: string): unknown {
  if (flag.nullable && /^(null|none)$/i.test(text)) return null;
  if (flag.scalar === "number" && text.trim() !== "") {
    const value = Number(text);
    if (!Number.isNaN(value)) return value;
  }
  return text;
}

function helpAnnotation(flag: Flag): string {
  if (flag.required) return "(required)";
  if (flag.defaultValue !== undefined) return `(default: ${formatValue(flag.defaultValue)})`;
  return "(optional)";
}

function formatValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "True" : "False";
  return String(value);
}

function renderHelp(prog: string, description: string, flags: Flag[]): string {
  const scope = flags.map((f) => {
    const usage = f.flag + (f.kind === "list" ? " VALUE..." : f.kind === "bool" ? "" : " VALUE");
    return f.required ? usage : `[${usage}]`;
  });
  const lines = [`usage: ${prog} [-h] [--json OBJECT] ${scope.join(" ")}`.trim()];
  if (description) lines.push("", description);
  lines.push("", "options:");
  for (const flag of flags) {
    lines.push(`  ${flag.flag}`);
    lines.push(`    ${(flag.description + " " + helpAnnotation(flag)).trim()}`);
  }
  lines.push("  --json OBJECT");
  lines.push("    every argument as one JSON object; flags given as well take precedence");
  lines.push("  -h, --help");
  lines.push("    show this help message and exit");
  return lines.join("\n");
}

export interface ParsedArgs {
  flags: Record<string, unknown>;
  json: string | null;
}

/** Parse the argv of a tool. Help and usage errors are thrown; runCli handles them. */
export function parseToolArgs(prog: string, description: string, flags: Flag[], argv: string[]): ParsedArgs {
  const usage = renderHelp(prog, description, flags);
  let index = 0;
  const flagsOut: Record<string, unknown> = {};
  let json: string | null = null;

  while (index < argv.length) {
    const arg = argv[index]!;
    if (arg === "-h" || arg === "--help") throw new HelpRequested(usage);

    if (arg === "--json") {
      index += 1;
      if (index >= argv.length) throw new CliUsageError(usage, `${prog}: error: argument --json: expected one argument`);
      const next = argv[index]!;
      if (next.startsWith("--")) throw new CliUsageError(usage, `${prog}: error: argument --json: expected one argument`);
      json = next;
      index += 1;
      continue;
    }
    if (arg.startsWith("--json=")) {
      json = arg.slice("--json=".length);
      index += 1;
      continue;
    }

    const inlineAt = arg.indexOf("=");
    const flagName = inlineAt === -1 ? arg : arg.slice(0, inlineAt);
    const inlineValue = inlineAt === -1 ? undefined : arg.slice(inlineAt + 1);
    index += 1;

    const direct = flags.find((f) => f.flag === flagName);
    const negatedName = flagName.startsWith("--no-") ? flagName.slice(5) : null;
    const negated = negatedName !== null
      ? flags.find((f) => f.kind === "bool" && f.name === negatedName.replace(/-/g, "_"))
      : undefined;

    if (direct) {
      if (direct.kind === "bool") {
        if (inlineValue !== undefined) {
          throw new CliUsageError(usage, `${prog}: error: argument ${direct.flag}: expected no arguments`);
        }
        flagsOut[direct.name] = true;
        continue;
      }
      if (direct.kind === "value") {
        if (inlineValue !== undefined) {
          flagsOut[direct.name] = coerceFlagValue(direct, inlineValue);
          continue;
        }
        if (index >= argv.length || argv[index]!.startsWith("--")) {
          throw new CliUsageError(usage, `${prog}: error: argument ${direct.flag}: expected one argument`);
        }
        flagsOut[direct.name] = coerceFlagValue(direct, argv[index]!);
        index += 1;
        continue;
      }
      // list: nargs +
      const values: string[] = [];
      if (inlineValue !== undefined) values.push(inlineValue);
      while (index < argv.length && !argv[index]!.startsWith("--")) {
        values.push(argv[index]!);
        index += 1;
      }
      if (values.length === 0) {
        throw new CliUsageError(usage, `${prog}: error: argument ${direct.flag}: expected one argument`);
      }
      flagsOut[direct.name] = values.map((v) => coerceFlagValue({ ...direct, nullable: false }, v));
      continue;
    }

    if (negated) {
      if (inlineValue !== undefined) {
        throw new CliUsageError(usage, `${prog}: error: argument ${flagName}: expected no arguments`);
      }
      flagsOut[negated.name] = false;
      continue;
    }

    throw new CliUsageError(usage, `${prog}: error: unrecognized arguments: ${arg}`);
  }

  return { flags: flagsOut, json };
}
