import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { modelsCommand, RedactionUnavailable, redactPersonalData } from "../src/redact";
import { recallTool } from "../src/tools/recall";
import { MemoryStore } from "../src/store";

const FAKE = [process.execPath, path.join(import.meta.dir, "fixtures/fake_models.ts")];
const textOf = (result: any): string => result.content?.[0]?.text ?? "";

describe("finding vulcanus-models", () => {
  test("VULCANUS_MODELS_DIR wins and runs the project's entry with this bun", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vulcanus-models-dir-"));
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src/index.ts"), "");
    expect(modelsCommand({ VULCANUS_MODELS_DIR: dir, PATH: "" }, "/nowhere")).toEqual([process.execPath, path.join(dir, "src/index.ts")]);
    fs.mkdirSync(path.join(dir, "dist"));
    fs.writeFileSync(path.join(dir, "dist/index.js"), "");
    expect(modelsCommand({ VULCANUS_MODELS_DIR: dir, PATH: "" }, "/nowhere")).toEqual([process.execPath, path.join(dir, "dist/index.js")]);
  });

  test("then the command on PATH", () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "vulcanus-models-bin-"));
    const exe = path.join(bin, "vulcanus-models");
    fs.writeFileSync(exe, "#!/bin/sh\n", { mode: 0o755 });
    expect(modelsCommand({ PATH: bin }, "/nowhere")).toEqual([exe]);
  });

  test("then the sibling apps/models of this checkout", () => {
    const sibling = path.resolve(import.meta.dir, "../../models");
    expect(modelsCommand({ PATH: "" })).toEqual([process.execPath, path.join(sibling, "src/index.ts")]);
    expect(modelsCommand({ PATH: "" }, "/nowhere")).toBeNull();
  });
});

describe("redaction through vulcanus-models", () => {
  test("sends the texts on stdin and returns them redacted, in order", async () => {
    expect(await redactPersonalData(["Ana lives in Berlin", "Ana"], FAKE)).toEqual(["[GIVEN_NAME_1] lives in Berlin", "[GIVEN_NAME_1]"]);
  });

  test("without vulcanus-models it refuses instead of returning the text", async () => {
    await expect(redactPersonalData(["Ana lives in Berlin"], null)).rejects.toThrow(RedactionUnavailable);
    await expect(redactPersonalData(["Ana lives in Berlin"], null)).rejects.toThrow("vulcanus-models");
  });

  test("a failing model reports its reason", async () => {
    await expect(redactPersonalData(["Ana lives in Berlin"], [...FAKE, "--fail"])).rejects.toThrow("model download refused");
  });

  test("an answer of the wrong shape is refused", async () => {
    await expect(redactPersonalData(["a", "b"], ["sh", "-c", 'cat >/dev/null; echo \'{"texts": ["a"]}\'', "--"])).rejects.toThrow("returned no text");
  });
});

describe("memory_recall(redact=true)", () => {
  function store() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vulcanus-memory-redaction-"));
    return new MemoryStore(path.join(dir, "memory.db"));
  }

  test("text, entities and links are redacted piece by piece, with no structured copy of the originals", async () => {
    const s = store();
    await s.remember("Ana lives in Berlin", { entities: ["Ana", "Berlin"] });
    await s.remember("Berlin is cold in winter", { entities: ["Berlin"] });
    const seen: string[][] = [];
    const tool = recallTool(s, ["user"], async (texts) => {
      seen.push(texts);
      return texts.map((t) => t.replaceAll("Ana", "[GIVEN_NAME_1]").replaceAll("Berlin", "[CITY_1]"));
    });
    const result = (await tool.execute({ query: "Ana", redact: true }, undefined as any)) as any;
    const text = textOf(result);
    expect(text).toContain("[GIVEN_NAME_1] lives in [CITY_1]  ([GIVEN_NAME_1], [CITY_1] ·");
    expect(text).toContain("← related via [CITY_1]");
    expect(text).toContain("(personal data redacted)");
    expect(text).not.toContain("Ana");
    expect(text).not.toContain("Berlin");
    expect(result.structuredContent).toBeUndefined();
    expect(seen).toHaveLength(1); // one call for the whole answer
    expect(seen[0]).toEqual(["Ana lives in Berlin", "Ana", "Berlin", "Berlin is cold in winter"]); // each piece once
  });

  test("when redaction is unavailable the memories are not returned", async () => {
    const s = store();
    await s.remember("Ana lives in Berlin", { entities: ["Ana"] });
    const tool = recallTool(s, ["user"], async () => {
      throw new RedactionUnavailable("it needs the Vulcanus model tools (`vulcanus-models`), which are not installed");
    });
    const result = (await tool.execute({ query: "Ana", redact: true }, undefined as any)) as any;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Redaction is unavailable");
    expect(textOf(result)).not.toContain("Ana");
  });
});

// Runs Redact for real through the SDK (apps/models); the model is downloaded on first use.
test.skipIf(!process.env.VULCANUS_LIVE_MODELS)("live: the Redact model through apps/models", async () => {
  const [text, entity] = await redactPersonalData(["Ana Pérez's email is ana@example.com", "Ana Pérez"]);
  expect(text).toBe("[GIVEN_NAME_1] [SURNAME_1] email is [EMAIL_1]");
  expect(entity).toBe("[GIVEN_NAME_1] [SURNAME_1]");
}, 600_000);
