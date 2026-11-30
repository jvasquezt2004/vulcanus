import { expect, test } from "bun:test";
import { z } from "zod";
import { defineTool } from "../src/direct-tool";
import { invalidArguments, structuredResult, textResult } from "../src/text";

test("definition carries name, description and the JSON schema of the args", () => {
  const tool = defineTool({
    name: "hello",
    description: "Says hello.",
    schema: z.object({ who: z.string(), loud: z.boolean().default(false) }),
    run: async () => textResult("hi"),
  });
  expect(tool.definition.name).toBe("hello");
  expect(tool.definition.description).toBe("Says hello.");
  expect(tool.definition.inputSchema["type"]).toBe("object");
  expect(tool.definition.inputSchema["properties"]).toBeDefined();
  expect(Object.keys(tool.definition.inputSchema["properties"] as Record<string, unknown>)).toContain("who");
});

test("execute runs the tool and returns its result", async () => {
  const tool = defineTool({
    name: "noop",
    description: "No-op.",
    schema: z.object({ n: z.number() }),
    run: async (args) => structuredResult(`got ${args.n}`, { n: args.n }),
  });
  const result = await tool.execute({ n: 42 });
  expect(result.content[0]!.text).toBe("got 42");
  expect(result.structuredContent).toEqual({ n: 42 });
});

test("invalid arguments produce the same error shape as Python, not a throw", async () => {
  const tool = defineTool({
    name: "bad",
    description: "Bad.",
    schema: z.object({ n: z.number() }),
    run: async () => textResult("never"),
  });
  const result = await tool.execute({ n: "nope" });
  expect(result.isError).toBe(true);
  expect(result.content[0]!.text).toMatch(/^Invalid arguments for bad: n: /);
});

test("validation failures list every problem with a dotted path", () => {
  const parsed = z.object({ nested: z.object({ a: z.string() }) }).safeParse({ nested: { a: 1 } });
  expect(parsed.success).toBe(false);
  const result = invalidArguments("tool", parsed.error!);
  expect(result.content[0]!.text).toMatch(/^Invalid arguments for tool: nested\.a: /);
});

test("invalid argument loc falls back to 'arguments' when the path is empty", () => {
  const result = invalidArguments("tool", z.object({ n: z.number() }).safeParse(null).error!);
  expect(result.content[0]!.text).toMatch(/^Invalid arguments for tool: arguments: /);
});

test("a tool whose run throws propagates the error to the caller", async () => {
  const tool = defineTool({
    name: "boom",
    description: "Boom.",
    schema: z.object({}),
    run: async () => {
      throw new Error("memory 7 not found");
    },
  });
  await expect(tool.execute({})).rejects.toThrow("memory 7 not found");
});
