import { describe, expect, test } from "bun:test";
import type { ChatEvent } from "../../shared/harness";
import { OpenCodeStreamMapper, parseOpenCodeModels } from "./opencode";

const mapAll = (lines: unknown[]): ChatEvent[] => {
	const mapper = new OpenCodeStreamMapper();
	return lines.flatMap((line) => mapper.map(line));
};

describe("OpenCodeStreamMapper", () => {
	test("reports the session once and forwards only new text of re-sent parts", () => {
		const events = mapAll([
			{ type: "reasoning", sessionID: "ses_1", part: { id: "p0", text: "Look" } },
			{ type: "text", sessionID: "ses_1", part: { id: "p1", text: "Hel" } },
			{ type: "text", sessionID: "ses_1", part: { id: "p1", text: "Hello" } },
			{ type: "text", sessionID: "ses_1", part: { id: "p1", text: "Hello" } },
		]);
		expect(events).toEqual([
			{ type: "session", sessionId: "ses_1" },
			{ type: "reasoning-delta", id: "p0", delta: "Look" },
			{ type: "text-delta", id: "p1", delta: "Hel" },
			{ type: "text-delta", id: "p1", delta: "lo" },
		]);
	});

	test("emits a tool call once and its result when it settles", () => {
		const events = mapAll([
			{ type: "tool_use", part: { id: "t1", tool: "bash", state: { status: "running", input: { command: "ls" } } } },
			{ type: "tool_use", part: { id: "t1", tool: "bash", state: { status: "completed", input: { command: "ls" }, output: "a.txt" } } },
			{ type: "tool_use", part: { id: "t2", tool: "read", state: { status: "error", input: {}, error: "missing" } } },
		]);
		expect(events).toEqual([
			{ type: "tool-call", id: "t1", name: "bash", input: { command: "ls" } },
			{ type: "tool-result", id: "t1", output: "a.txt", isError: false },
			{ type: "tool-call", id: "t2", name: "read", input: {} },
			{ type: "tool-result", id: "t2", output: "missing", isError: true },
		]);
	});

	test("reports errors with the most specific message", () => {
		expect(mapAll([{ type: "error", error: { name: "APIError", data: { message: "rate limited" } } }])).toEqual([
			{ type: "error", message: "rate limited" },
		]);
		expect(mapAll([{ type: "error", error: { name: "UnknownError" } }])).toEqual([{ type: "error", message: "UnknownError" }]);
	});
});

test("parseOpenCodeModels keeps enabled active models and marks the default", () => {
	const models = parseOpenCodeModels(
		{
			data: [
				{ providerID: "anthropic", modelID: "opus", name: "Opus", variants: [{ id: "high" }, { id: "max" }] },
				{ providerID: "ollama", modelID: "qwen", status: "active" },
				{ providerID: "x", modelID: "off", enabled: false },
				{ providerID: "x", modelID: "old", status: "deprecated" },
				{ modelID: "orphan" },
			],
		},
		"ollama/qwen",
	);
	expect(models).toEqual([
		{ id: "anthropic/opus", label: "Opus", group: "anthropic", efforts: [{ id: "high", label: "High" }, { id: "max", label: "Max" }], isDefault: false },
		{ id: "ollama/qwen", label: "qwen", group: "ollama", efforts: [], isDefault: true },
	]);
});
