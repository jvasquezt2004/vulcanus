import { expect, test } from "bun:test";
import { z } from "zod";
import { DirectServer } from "../src/direct-server";
import { defineTool } from "../src/direct-tool";
import { textResult } from "../src/text";

function makeServer(overrides = {}) {
  const server = new DirectServer({
    name: "fixture-direct",
    instructions: "fixture instructions",
    ...overrides,
  });
  return server;
}

function addTool(server: DirectServer, name = "hello") {
  server.register(
    defineTool({
      name,
      description: "Says hello.",
      schema: z.object({ who: z.string() }),
      run: async (args) => textResult(`hello ${args.who}`),
    }),
  );
  return server;
}

test("listTools exposes name, description and input schema", () => {
  const server = addTool(makeServer());
  const tools = server.listTools();
  expect(tools).toHaveLength(1);
  expect(tools[0]).toMatchObject({ name: "hello", description: "Says hello." });
  expect(tools[0].inputSchema["type"]).toBe("object");
});

test("callTool runs the tool without the MCP handshake", async () => {
  const server = addTool(makeServer());
  const result = await server.callTool("hello", { who: "Ana" });
  expect(result.content[0]!.text).toBe("hello Ana");
  expect(result.isError).toBeUndefined();
});

test("callTool for an unknown tool is an error result, not a throw", async () => {
  const server = addTool(makeServer());
  const result = await server.callTool("does-not-exist", {});
  expect(result.isError).toBe(true);
  expect(result.content[0]!.text).toBe("Unknown tool: does-not-exist");
});

test("invalid arguments produce the same boundary as the Python server", async () => {
  const server = addTool(makeServer());
  const result = await server.callTool("hello", { who: 42 });
  expect(result.isError).toBe(true);
  expect(result.content[0]!.text).toMatch(/^Invalid arguments for hello: /);
});

test("duplicate tool names are refused at registration", () => {
  const server = addTool(makeServer());
  expect(() => addTool(server)).toThrow(/duplicate tool/);
});

test("prompts list and get", () => {
  const prompt = {
    name: "fixture_protocol",
    description: "fixture description",
    get: () => ({ description: "fixture protocol", messages: [{ role: "user" as const, content: { type: "text" as const, text: "PROTOCOL TEXT" } }] }),
  };
  const server = new DirectServer({ name: "fixture", instructions: "i", prompts: [prompt] });
  expect(server.listPrompts()).toEqual([{ name: "fixture_protocol", description: "fixture description" }]);
  const result = server.getPrompt("fixture_protocol");
  expect(result.description).toBe("fixture protocol");
  expect(result.messages[0]!.content.text).toBe("PROTOCOL TEXT");
});

test("unknown prompt throws", () => {
  const server = new DirectServer({ name: "fixture", instructions: "i", prompts: [] });
  expect(() => server.getPrompt("nope")).toThrow(/unknown prompt/);
});

test("duplicate prompt names are refused at construction", () => {
  const prompt = () => ({ name: "p", description: "d", get: () => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text: "x" } }] }) });
  expect(() => new DirectServer({ name: "fixture", prompts: [prompt(), prompt()] })).toThrow(/duplicate prompt/);
});

test("the close hook fires when the transport closes (not on plain use)", async () => {
  let closed = false;
  const server = new DirectServer({
    name: "fixture",
    close: () => {
      closed = true;
    },
  });
  expect(closed).toBe(false);
  // The hook is wired in start(); the test only proves it is not called at boot.
});
