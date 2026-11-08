import { describe, expect, test } from "bun:test";
import type { ChatEvent } from "../../shared/harness";
import { CodexNotificationMapper } from "./codex";

const mapAll = (notes: { method: string; params: Record<string, unknown> }[]): ChatEvent[] => {
	const mapper = new CodexNotificationMapper();
	return notes.flatMap((note) => mapper.map(note));
};

describe("CodexNotificationMapper", () => {
	test("streams deltas and does not repeat completed items", () => {
		const events = mapAll([
			{ method: "item/reasoning/summaryTextDelta", params: { itemId: "r1", delta: "Thinking" } },
			{ method: "item/completed", params: { item: { id: "r1", type: "reasoning", summary: ["Thinking"], content: [] } } },
			{ method: "item/started", params: { item: { id: "c1", type: "commandExecution", command: "ls" } } },
			{ method: "item/started", params: { item: { id: "c1", type: "commandExecution", command: "ls" } } },
			{ method: "item/completed", params: { item: { id: "c1", type: "commandExecution", command: "ls", aggregatedOutput: "nope", exitCode: 2 } } },
			{ method: "item/agentMessage/delta", params: { itemId: "m1", delta: "Hi" } },
			{ method: "item/completed", params: { item: { id: "m1", type: "agentMessage", text: "Hi" } } },
			{ method: "turn/completed", params: { turn: { status: "completed" } } },
		]);
		expect(events).toEqual([
			{ type: "reasoning-delta", id: "r1", delta: "Thinking" },
			{ type: "tool-call", id: "c1", name: "shell", input: { command: "ls" } },
			{ type: "tool-result", id: "c1", output: "nope", isError: true },
			{ type: "text-delta", id: "m1", delta: "Hi" },
			{ type: "finish" },
		]);
	});

	test("emits completed items that never streamed", () => {
		const events = mapAll([
			{ method: "item/completed", params: { item: { id: "r2", type: "reasoning", summary: ["Plan"], content: ["detail"] } } },
			{ method: "item/completed", params: { item: { id: "m2", type: "agentMessage", text: "Done" } } },
			{
				method: "item/completed",
				params: { item: { id: "t1", type: "mcpToolCall", server: "vulcanus", tool: "transcribe", arguments: { path: "a.wav" }, result: { content: [{ type: "text", text: "hello" }] } } },
			},
			{ method: "item/completed", params: { item: { id: "t2", type: "mcpToolCall", server: "vulcanus", tool: "x", error: { message: "bad" } } } },
			{ method: "item/completed", params: { item: { id: "f1", type: "fileChange", changes: [{ path: "a" }], status: "completed" } } },
		]);
		expect(events).toEqual([
			{ type: "reasoning-delta", id: "r2", delta: "Plan\n\ndetail" },
			{ type: "text-delta", id: "m2", delta: "Done" },
			{ type: "tool-call", id: "t1", name: "vulcanus.transcribe", input: { path: "a.wav" } },
			{ type: "tool-result", id: "t1", output: "hello", isError: false },
			{ type: "tool-call", id: "t2", name: "vulcanus.x", input: {} },
			{ type: "tool-result", id: "t2", output: "bad", isError: true },
			{ type: "tool-call", id: "f1", name: "apply_patch", input: { changes: [{ path: "a" }] } },
			{ type: "tool-result", id: "f1", output: [{ path: "a" }], isError: false },
		]);
	});

	test("reports failed turns as errors", () => {
		expect(mapAll([{ method: "turn/completed", params: { turn: { status: "failed", error: { message: "quota" } } } }])).toEqual([
			{ type: "error", message: "quota" },
		]);
	});
});
