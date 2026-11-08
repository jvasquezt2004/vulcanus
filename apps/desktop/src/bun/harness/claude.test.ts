import { describe, expect, test } from "bun:test";
import type { ChatEvent } from "../../shared/harness";
import { ClaudeStreamMapper, parseClaudeModels } from "./claude";

const mapAll = (lines: unknown[]): ChatEvent[] => {
	const mapper = new ClaudeStreamMapper();
	return lines.flatMap((line) => mapper.map(line));
};

const stream = (event: Record<string, unknown>) => ({ type: "stream_event", event });

describe("ClaudeStreamMapper", () => {
	test("streams partial messages and does not repeat them from the full message", () => {
		const events = mapAll([
			{ type: "system", subtype: "init", session_id: "s-1" },
			stream({ type: "message_start", message: { id: "msg1" } }),
			stream({ type: "content_block_start", index: 0, content_block: { type: "thinking" } }),
			stream({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Hmm" } }),
			stream({ type: "content_block_start", index: 1, content_block: { type: "text" } }),
			stream({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hel" } }),
			stream({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "lo" } }),
			stream({ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_1", name: "Bash" } }),
			stream({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"command":' } }),
			stream({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"ls"}' } }),
			stream({ type: "content_block_stop", index: 2 }),
			{
				type: "assistant",
				message: {
					id: "msg1",
					content: [
						{ type: "thinking", thinking: "Hmm" },
						{ type: "text", text: "Hello" },
						{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } },
					],
				},
			},
			{ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "a.txt" }] }] } },
			{ type: "result", subtype: "success" },
		]);
		expect(events).toEqual([
			{ type: "session", sessionId: "s-1" },
			{ type: "reasoning-delta", id: "msg1:0", delta: "Hmm" },
			{ type: "text-delta", id: "msg1:1", delta: "Hel" },
			{ type: "text-delta", id: "msg1:1", delta: "lo" },
			{ type: "tool-call", id: "toolu_1", name: "Bash", input: { command: "ls" } },
			{ type: "tool-result", id: "toolu_1", output: "a.txt", isError: false },
			{ type: "finish" },
		]);
	});

	test("uses complete messages when partial streaming is unavailable", () => {
		const events = mapAll([
			{
				type: "assistant",
				message: {
					id: "msg2",
					content: [
						{ type: "text", text: "Done" },
						{ type: "tool_use", id: "toolu_2", name: "Read", input: { path: "x" } },
					],
				},
			},
			{ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_2", content: "boom", is_error: true }] } },
		]);
		expect(events).toEqual([
			{ type: "text-delta", id: "msg2:0", delta: "Done" },
			{ type: "tool-call", id: "toolu_2", name: "Read", input: { path: "x" } },
			{ type: "tool-result", id: "toolu_2", output: "boom", isError: true },
		]);
	});

	test("ignores sub-agent internals and keeps unparseable tool input", () => {
		const events = mapAll([
			{ type: "assistant", parent_tool_use_id: "toolu_parent", message: { id: "sub", content: [{ type: "text", text: "inner" }] } },
			stream({ type: "message_start", message: { id: "msg3" } }),
			stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_3", name: "Edit" } }),
			stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{oops" } }),
			stream({ type: "content_block_stop", index: 0 }),
		]);
		expect(events).toEqual([{ type: "tool-call", id: "toolu_3", name: "Edit", input: { raw: "{oops" } }]);
	});

	test("reports failed results as errors", () => {
		expect(mapAll([{ type: "result", subtype: "error_max_turns", is_error: true, errors: ["Too many turns"] }])).toEqual([
			{ type: "error", message: "Too many turns" },
		]);
		expect(mapAll([{ type: "result", subtype: "error_during_execution" }])).toEqual([
			{ type: "error", message: "Claude Code ended with error_during_execution" },
		]);
	});
});

test("parseClaudeModels keeps effort levels only when supported", () => {
	expect(
		parseClaudeModels([
			{ value: "default", displayName: "Default", supportsEffort: true, supportedEffortLevels: ["low", "xhigh"] },
			{ value: "haiku", description: "Fast" },
			{ displayName: "no id" },
		]),
	).toEqual([
		{ id: "default", label: "Default", description: undefined, efforts: [{ id: "low", label: "Low" }, { id: "xhigh", label: "Extra high" }], isDefault: true },
		{ id: "haiku", label: "haiku", description: "Fast", efforts: [], isDefault: false },
	]);
});
