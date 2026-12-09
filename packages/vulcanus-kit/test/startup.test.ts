import { expect, test } from "bun:test";
import { runStartupContext } from "../src/startup";

test("prints the block with a trailing newline (Python print semantics) and exits", async () => {
  let printed: string[] = [];
  let exited = false;
  await runStartupContext({
    block: () => "- [user] Ana lives in Berlin",
    write: (text) => printed.push(text),
    exit: () => {
      exited = true;
    },
  });
  expect(printed).toEqual(["- [user] Ana lives in Berlin\n"]);
  expect(exited).toBe(true);
});

test("an empty block prints just a newline", async () => {
  let printed: string[] = [];
  await runStartupContext({ block: () => "", write: (t) => printed.push(t), exit: () => {} });
  expect(printed).toEqual(["\n"]);
});

test("the block is awaited (async blocks work)", async () => {
  let printed: string[] = [];
  await runStartupContext({ block: async () => "async block", write: (t) => printed.push(t), exit: () => {} });
  expect(printed).toEqual(["async block\n"]);
});
