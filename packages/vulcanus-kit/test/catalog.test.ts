import { expect, test } from "bun:test";
import { slug, jsonType, Entry, Catalog } from "../src/catalog";

test("slug strips unsupported characters and underscores", () => {
  expect(slug("hello world")).toBe("hello_world");
  expect(slug("a::b__c")).toBe("a_b__c");
  expect(slug("__weird name__")).toBe("weird_name");
  expect(slug("a/b")).toBe("a_b");
  expect(slug("")).toBe("x");
  expect(slug("---")).toBe("---"); // hyphens are valid
  expect(slug("!!!")).toBe("x");
});

test("jsonType reads the type or the non-null branch of anyOf", () => {
  expect(jsonType({ type: "integer" })).toBe("integer");
  expect(jsonType({ type: "object" })).toBe("object");
  expect(jsonType({ anyOf: [{ type: "string" }, { type: "null" }] })).toBe("string");
  expect(jsonType({ anyOf: [{ type: "string" }, { type: "boolean" }] })).toBe("boolean|string");
  expect(jsonType({ anyOf: [{ type: "string" }, { type: "null" }, { type: "number" }] })).toBe("number|string");
  expect(jsonType({})).toBe("");
  expect(jsonType(null)).toBe("");
  expect(jsonType("string")).toBe("");
});

test("entry text, summary, short and exposed", () => {
  const entry = new Entry("vulcanus__transcribe_audio", "vulcanus", {
    name: "transcribe_audio",
    description: "Transcribe speech in an audio file. Other sentences.",
    inputSchema: {
      type: "object",
      properties: {
        audio_file: { type: "string", description: "Path to the recording" },
        out: { type: "string", description: "Prefix of the file" },
      },
      required: ["audio_file"],
    },
  });
  expect(entry.description).toBe("Transcribe speech in an audio file. Other sentences.");
  expect(entry.schema).toEqual({
    type: "object",
    properties: {
      audio_file: { type: "string", description: "Path to the recording" },
      out: { type: "string", description: "Prefix of the file" },
    },
    required: ["audio_file"],
  });
  expect(entry.params.map((p) => [p[0], p[1], p[3]])).toEqual([
    ["audio_file", "string", true],
    ["out", "string", false],
  ]);
  expect(entry.text).toBe(
    "transcribe_audio vulcanus Transcribe speech in an audio file. Other sentences. audio_file Path to the recording out Prefix of the file",
  );
  expect(entry.summary).toBe("transcribe audio: Transcribe speech in an audio file. Other sentences.");
  expect(entry.short).toBe("Transcribe speech in an audio file");
  expect(entry.exposed().name).toBe("vulcanus__transcribe_audio");
  expect(entry.exposed().description).toBe(entry.tool.description);
});

test("short truncates long descriptions", () => {
  const entry = new Entry("mcp__tool", "mcp", {
    name: "tool",
    description: "x".repeat(100),
  });
  expect(entry.short.length).toBeLessThanOrEqual(70);
  expect(entry.short.endsWith("...")).toBe(true);
});

test("short falls back when the description is empty", () => {
  const entry = new Entry("mcp__tool", "mcp", {
    name: "tool",
  });
  expect(entry.description).toBe("");
  expect(entry.short).toBe("");
});

test("catalog namespaces tools and dedups colliding names", () => {
  const sources = [
    {
      name: "vulcanus",
      instructions: null,
      tools: [
        { name: "transcribe_audio", description: "d" },
        { name: "transcribe_audio", description: "d2" }, // same name twice
        { name: "tool-with-a-very-long-name-that-exceeds-the-sixty-four-character-cap-without-ending", description: "d3" },
      ],
    },
    {
      name: "media",
      instructions: null,
      tools: [{ name: "remove_background", description: "d" }],
    },
  ];
  const catalog = new Catalog(sources);
  expect(catalog.length).toBe(4);
  const names = catalog.entries.map((e) => e.name);
  expect(names[0]).toBe("vulcanus__transcribe_audio");
  expect(names[1]).toBe("vulcanus__transcribe_audio_1"); // dedup suffix
  expect(names[2]!.length).toBeLessThanOrEqual(64);
  expect(names[3]).toBe("media__remove_background");
  expect(catalog.byName.get("media__remove_background")).toBe(3);
  expect(catalog.byName.size).toBe(4);
});

test("catalog indexText switches from the full list to per-server counts past 40 entries", () => {
  const big = {
    name: "big",
    instructions: "First instruction line\nsecond line",
    tools: Array.from({ length: 45 }, (_, i) => ({ name: `tool_${i}`, description: `desc ${i}` })),
  };
  const small = {
    name: "small",
    instructions: "Small server\nmore",
    tools: [{ name: "tool_a", description: "d" }],
  };
  const catalog = new Catalog([small, big]);
  const smallText = new Catalog([small]).indexText([small]);
  expect(smallText).toContain("Tools available:");
  expect(smallText).toContain("small__tool_a");
  const bigText = catalog.indexText([small, big]);
  expect(bigText).toContain("Servers behind this one:");
  expect(bigText.split("\n")).toContain("- small (1 tools): Small server");
  expect(bigText.split("\n")).toContain("- big (45 tools): First instruction line");
  expect(bigText.length).toBeGreaterThan(0);
});
