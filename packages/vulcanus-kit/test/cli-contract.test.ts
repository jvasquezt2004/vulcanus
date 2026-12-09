import { expect, test, describe, beforeEach, afterEach } from "bun:test";
import { z } from "zod";
import { runCli } from "../src/cli-contract";
import { summarizeFields, parseToolArgs, CliUsageError, HelpRequested } from "../src/cli-parser";
import { listTable, firstSentence } from "../src/cli-output";

type CliToolT = ReturnType<typeof fixtureTool>;

function fixtureTool() {
  return {
    name: "generate_demo",
    description: "Generate a demo chart. Does something. Does something else.",
    argsSchema: z.object({
      x: z.coerce.number().describe("the x value"),
      flag: z.boolean().default(false).describe("a switch"),
      tags: z.array(z.string()).default([]).describe("list of tags"),
      size_max: z.coerce.number().default(20).describe("largest point"),
      optional: z.string().optional().describe("an optional one"),
    }),
    resultSchema: z.object({ ok: z.coerce.boolean(), x: z.coerce.number() }),
    run: (args: Record<string, unknown>) => ({ ok: true, x: args.x }),
  };
}

let stdout: string[] = [];
let stderr: string[] = [];
let realLog: typeof console.log;
let realError: typeof console.error;

beforeEach(() => {
  stdout = [];
  stderr = [];
  realLog = console.log;
  realError = console.error;
  console.log = (...args: unknown[]) => stdout.push(args.join(" "));
  console.error = (...args: unknown[]) => stderr.push(args.join(" "));
});

afterEach(() => {
  console.log = realLog;
  console.error = realError;
});

describe("summarizeFields", () => {
  test("one entry per field, bool/list/value kinds, defaults and required", () => {
    const tool = fixtureTool();
    const flags = summarizeFields(tool.argsSchema as z.ZodObject);
    const byName = Object.fromEntries(flags.map((f) => [f.name, f]));
    expect(byName.x).toMatchObject({ kind: "value", required: true, defaultValue: undefined });
    expect(byName.flag).toMatchObject({ kind: "bool", required: false, defaultValue: false });
    expect(byName.tags).toMatchObject({ kind: "list", required: false, defaultValue: [] });
    expect(byName.size_max).toMatchObject({ kind: "value", required: false, defaultValue: 20 });
    expect(byName.optional).toMatchObject({ kind: "value", required: false, defaultValue: undefined });
    expect(byName.size_max.flag).toBe("--size-max");
  });
});

describe("parseToolArgs", () => {
  test("bool/list/value flags, JSON precedence, negation", () => {
    const tool = fixtureTool();
    const flags = summarizeFields(tool.argsSchema as z.ZodObject);
    const parsed = parseToolArgs(
      "charts generate_demo",
      "",
      flags,
      ["--json", '{"x":1,"flag":true,"size_max":10}', "--flag", "--size-max", "42", "--tags", "a", "b", "c"],
    );
    expect(parsed.json).toBe('{"x":1,"flag":true,"size_max":10}');
    expect(parsed.flags.x).toBeUndefined();
    expect(parsed.flags.flag).toBe(true);
    expect(parsed.flags.size_max).toBe(42); // numbers are parsed before validation, like pydantic's lax mode
    expect(parsed.flags.optional).toBeUndefined();
    expect(parsed.flags.tags).toEqual(["a", "b", "c"]);
  });

  test("flag text is coerced: numbers parsed, null/none for nullable flags, bad numbers left for the schema", () => {
    const schema = z.object({
      n: z.number().default(1),
      maybe: z.number().nullable().default(null),
      word: z.string().nullable().default(null),
      many: z.array(z.number()).default([]),
    });
    const flags = summarizeFields(schema);
    const parsed = parseToolArgs("t", "", flags, ["--n", "2.5", "--maybe", "none", "--word", "null", "--many", "1", "2"]);
    expect(parsed.flags).toEqual({ n: 2.5, maybe: null, word: null, many: [1, 2] });
    expect(parseToolArgs("t", "", flags, ["--n", "abc"]).flags.n).toBe("abc");
    expect(schema.safeParse({ n: "abc" }).success).toBe(false);
  });

  test("boolean negation sets false", () => {
    const tool = fixtureTool();
    const flags = summarizeFields(tool.argsSchema as z.ZodObject);
    const parsed = parseToolArgs("charts generate_demo", "", flags, ["--no-flag"]);
    expect(parsed.flags.flag).toBe(false);
  });

  test("unknown flag throws CliUsageError", () => {
    const tool = fixtureTool();
    const flags = summarizeFields(tool.argsSchema as z.ZodObject);
    expect(() =>
      parseToolArgs("charts generate_demo", "", flags, ["--nonexistent", "x"]),
    ).toThrow(CliUsageError);
  });

  test("help request throws HelpRequested", () => {
    const tool = fixtureTool();
    const flags = summarizeFields(tool.argsSchema as z.ZodObject);
    expect(() => parseToolArgs("charts generate_demo", "", flags, ["--help"])).toThrow(HelpRequested);
  });
});

describe("runCli: boundaries", () => {
  test("no args prints usage and returns 0", async () => {
    const code = await runCli("charts", [fixtureTool() as CliToolT], {}, []);
    expect(code).toBe(0);
    expect(stdout[0]).toContain("Usage: charts <command> [arguments]");
    expect(stdout[0]).toContain("charts list");
  });

  test("list prints the table and a stderr hint and returns 0", async () => {
    const code = await runCli("charts", [fixtureTool() as CliToolT], {}, ["list"]);
    expect(code).toBe(0);
    const lines = stdout.join("\n").split("\n");
    const first = lines[0]!;
    expect(first.startsWith("generate_demo")).toBe(true);
    expect(first).toContain("Generate a demo chart");
    expect(stderr.join("\n")).toContain("Arguments of a tool: charts <tool> --help");
  });

  test("unknown command returns 2", async () => {
    const code = await runCli("charts", [fixtureTool() as CliToolT], {}, ["nope"]);
    expect(code).toBe(2);
    expect(stderr.join("\n")).toContain("unknown command 'nope'");
  });

  test("help exits 0 with the usage text", async () => {
    const code = await runCli("charts", [fixtureTool() as CliToolT], {}, ["generate_demo", "--help"]);
    expect(code).toBe(0);
    expect(stdout.join("\n")).toContain("usage: charts generate_demo");
    expect(stdout.join("\n")).toContain("--size-max");
    // help prints the coercion-relevant defaults
    expect(stdout.join("\n")).toContain("default: 20");
  });

  test("invalid arguments print the problem and return 2", async () => {
    // non-numeric x
    const code = await runCli("charts", [fixtureTool() as CliToolT], {}, ["generate_demo", "--x", "not-a-number"]);
    expect(code).toBe(2);
    expect(stderr.join("\n")).toContain("Invalid arguments for generate_demo:");
    expect(stderr.join("\n")).toContain("x:");
  });

  test("tool failure returns 1 and prints `<tool> failed: ...`", async () => {
    const tool = fixtureTool();
    const failing = {
      ...tool,
      run: () => { throw new Error("boom"); },
    };
    const code = await runCli("charts", [failing as CliToolT], {}, ["generate_demo", "--x", "1"]);
    expect(code).toBe(1);
    expect(stderr.join("\n")).toBe("generate_demo failed: boom\n".replace("\n", "").length === 0 ? "" : stderr.join("\n"));
    expect(stderr.join("\n").trim()).toBe("generate_demo failed: boom");
  });

  test("unknown tool flag returns 2 with usage on stderr", async () => {
    const code = await runCli("charts", [fixtureTool() as CliToolT], {}, ["generate_demo", "--bogus", "1"]);
    expect(code).toBe(2);
    expect(stderr.join("\n")).toContain("unrecognized arguments: --bogus");
  });

  test("successful run prints the result JSON and returns 0", async () => {
    const code = await runCli("charts", [fixtureTool() as CliToolT], {}, ["generate_demo", "--x", "1", "--tags", "a"]);
    expect(code).toBe(0);
    const line = stdout.join("\n").trim();
    const parsed = JSON.parse(line);
    expect(parsed.ok).toBe(true);
    expect(parsed.x).toBe(1);
  });

  test("--json with flags wins", async () => {
    const code = await runCli("charts", [fixtureTool() as CliToolT], {}, [
      "generate_demo", "--json", '{"x":5}', "--x", "7",
    ]);
    expect(code).toBe(0);
    expect(JSON.parse(stdout.join("\n").trim()).x).toBe(7);
  });

  test("--json must be an object", async () => {
    const code = await runCli("charts", [fixtureTool() as CliToolT], {}, ["generate_demo", "--json", "[1,2,3]"]);
    expect(code).toBe(2);
    expect(stderr.join("\n")).toContain("--json is not valid");
  });

  test("--json must parse", async () => {
    const code = await runCli("charts", [fixtureTool() as CliToolT], {}, ["generate_demo", "--json", "not-json"]);
    expect(code).toBe(2);
    expect(stderr.join("\n")).toContain("--json is not valid");
  });
});

describe("runCli: list + extra commands + catalog", () => {
  test("list includes extra commands and exits 0", async () => {
    const code = await runCli("charts", [fixtureTool() as CliToolT], {
      render: { description: "Render a spec", run: () => 0 },
    }, ["list"]);
    expect(code).toBe(0);
    expect(stdout.join("\n")).toContain("render");
    expect(stdout.join("\n")).toContain("Render a spec");
  });

  test("extra command dispatches and returns its exit code", async () => {
    const code = await runCli("charts", [fixtureTool() as CliToolT], {
      render: { description: "Render", run: () => 0 },
    }, ["render"]);
    expect(code).toBe(0);
  });

  test("catalog prints the envelope and exits 0", async () => {
    const code = await runCli("charts", [fixtureTool() as CliToolT], {}, ["catalog"]);
    expect(code).toBe(0);
    const catalog = JSON.parse(stdout.join("\n").trim());
    expect(catalog.version).toBe(1);
    expect(catalog.usesCatalog).toBe(true);
    expect(catalog.tools.length).toBe(1);
    expect(catalog.tools[0].name).toBe("charts__generate_demo");
    expect(catalog.tools[0].description).toContain("Generate a demo chart.");
    expect(catalog.tools[0].inputSchema.properties.x).toBeDefined();
    expect(catalog.tools[0].outputSchema).toBeDefined();
  });
});

describe("listTable / firstSentence", () => {
  test("table pads to the longest name", () => {
    const table = listTable([["generate_demo", "a"], ["x", "b"]]);
    expect(table.split("\n")[0]).toMatch(/^generate_demo  a/);
    expect(firstSentence("One. Two. Three.")).toBe("One");
    expect(firstSentence("One.  Two.")).toBe("One");
  });
});
