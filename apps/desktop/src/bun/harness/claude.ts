import type { ChatEvent, ModelInfo } from "../../shared/harness";
import { effortOption, JsonLinesHarness, type Invocation, type RunContext } from "./adapter";
import { claudeMcpConfig } from "./mcp/config";
import { jsonLines } from "./transport/json-lines";
import { TurnTracker } from "./turn-tracker";
import { harnessEnv } from "./util/env";
import { asArray, asRecord, asString, asStrings, tryParse } from "./util/json";
import { capture } from "./util/process";

const MODEL_PROBE_TIMEOUT_MS = 25_000;

type Block = { kind: "text" | "thinking" | "tool"; id: string; name?: string; json: string };

/**
 * Translates Claude Code's `--output-format stream-json` events into `ChatEvent`s. With
 * `--include-partial-messages` content arrives as `stream_event` deltas and the complete
 * `assistant` message repeats it; without, the complete message is the only source.
 */
export class ClaudeStreamMapper {
	private turn = new TurnTracker();
	private blocks = new Map<number, Block>();
	private messageId = "";

	map(raw: unknown): ChatEvent[] {
		const event = asRecord(raw);
		// Sub-agent internals carry a parent id; keep the thread to the main agent.
		if (event.parent_tool_use_id) return [];

		switch (event.type) {
			case "system": {
				const sessionId = asString(event.session_id);
				return event.subtype === "init" && sessionId ? [{ type: "session", sessionId }] : [];
			}
			case "stream_event":
				return this.streamEvent(asRecord(event.event));
			case "assistant":
				return this.assistantMessage(asRecord(event.message));
			case "user":
				return this.toolResults(asRecord(event.message));
			case "result":
				return this.result(event);
			default:
				return [];
		}
	}

	private streamEvent(event: Record<string, unknown>): ChatEvent[] {
		const index = typeof event.index === "number" ? event.index : -1;
		const block = this.blocks.get(index);
		switch (event.type) {
			case "message_start":
				this.messageId = asString(asRecord(event.message).id) ?? this.messageId;
				this.turn.markStreamed(this.messageId);
				this.blocks.clear();
				return [];
			case "content_block_start": {
				const start = asRecord(event.content_block);
				const id = `${this.messageId}:${index}`;
				if (start.type === "text") this.blocks.set(index, { kind: "text", id, json: "" });
				else if (start.type === "thinking") this.blocks.set(index, { kind: "thinking", id, json: "" });
				else if (start.type === "tool_use") this.blocks.set(index, { kind: "tool", id: asString(start.id) ?? id, name: asString(start.name), json: "" });
				return [];
			}
			case "content_block_delta": {
				const delta = asRecord(event.delta);
				const text = asString(delta.text);
				const thinking = asString(delta.thinking);
				if (block?.kind === "text" && delta.type === "text_delta" && text) return [{ type: "text-delta", id: block.id, delta: text }];
				if (block?.kind === "thinking" && delta.type === "thinking_delta" && thinking) return [{ type: "reasoning-delta", id: block.id, delta: thinking }];
				if (block?.kind === "tool" && delta.type === "input_json_delta") block.json += asString(delta.partial_json) ?? "";
				return [];
			}
			case "content_block_stop": {
				if (block?.kind !== "tool") return [];
				const input = block.json ? (tryParse(block.json) ?? { raw: block.json }) : {};
				return this.turn.toolCall(block.id, block.name ?? "tool", input);
			}
			default:
				return [];
		}
	}

	private assistantMessage(message: Record<string, unknown>): ChatEvent[] {
		const id = asString(message.id) ?? "";
		const streamed = this.turn.wasStreamed(id);
		return asArray(message.content).flatMap((raw, index): ChatEvent[] => {
			const block = asRecord(raw);
			const text = asString(block.text);
			const thinking = asString(block.thinking);
			if (block.type === "tool_use") return this.turn.toolCall(asString(block.id) ?? `${id}:${index}`, asString(block.name) ?? "tool", block.input ?? {});
			if (streamed) return [];
			if (block.type === "text" && text) return [{ type: "text-delta", id: `${id}:${index}`, delta: text }];
			if (block.type === "thinking" && thinking) return [{ type: "reasoning-delta", id: `${id}:${index}`, delta: thinking }];
			return [];
		});
	}

	private toolResults(message: Record<string, unknown>): ChatEvent[] {
		return asArray(message.content).flatMap((raw): ChatEvent[] => {
			const block = asRecord(raw);
			const id = asString(block.tool_use_id);
			if (block.type !== "tool_result" || !id) return [];
			return [{ type: "tool-result", id, output: flattenToolContent(block.content), isError: block.is_error === true }];
		});
	}

	private result(event: Record<string, unknown>): ChatEvent[] {
		if (event.is_error !== true && (!asString(event.subtype) || event.subtype === "success")) return [{ type: "finish" }];
		const detail = asString(event.result) ?? asArray(event.errors).map(String).join("\n");
		return [{ type: "error", message: detail || `Claude Code ended with ${String(event.subtype)}` }];
	}
}

function flattenToolContent(content: unknown): string {
	if (typeof content === "string") return content;
	return asStrings(asArray(content).map((part) => asRecord(part).text)).filter(Boolean).join("\n");
}

/** The `models` of Claude Code's `initialize` control response. */
export function parseClaudeModels(models: unknown): ModelInfo[] {
	return asArray(models).flatMap((raw): ModelInfo[] => {
		const model = asRecord(raw);
		const id = asString(model.value);
		if (!id) return [];
		const efforts = model.supportsEffort === true ? asStrings(model.supportedEffortLevels) : [];
		return [{ id, label: asString(model.displayName) ?? id, description: asString(model.description), efforts: efforts.map((e) => effortOption(e)), isDefault: id === "default" }];
	});
}

/** Flags that differ between Claude Code builds; passing an unknown one aborts the turn. */
interface ClaudeFlags {
	partialMessages: boolean;
	thinkingDisplay: boolean;
}

export class ClaudeAdapter extends JsonLinesHarness {
	readonly id = "claude" as const;
	readonly name = "Claude Code";
	protected readonly bin = "claude";
	private flags: Promise<ClaudeFlags> | undefined;

	/**
	 * Claude Code has no `models` subcommand, but its stream-json control channel answers
	 * `initialize` with the live model list (including supported effort levels).
	 */
	async listModels(): Promise<ModelInfo[]> {
		const bin = await this.requireBin();
		const proc = Bun.spawn([bin, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"], {
			env: await harnessEnv(),
			stdin: "pipe",
			stdout: "pipe",
			stderr: "ignore",
		});
		const timer = setTimeout(() => proc.kill(), MODEL_PROBE_TIMEOUT_MS);
		try {
			proc.stdin.write(`${JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } })}\n`);
			await proc.stdin.flush();
			for await (const raw of jsonLines(proc.stdout)) {
				const event = asRecord(raw);
				if (event.type !== "control_response") continue;
				const response = asRecord(event.response);
				if (response.subtype === "error") throw new Error(asString(response.error) ?? "Claude Code rejected initialize");
				const models = parseClaudeModels(asRecord(response.response).models);
				if (models.length === 0) throw new Error("Claude Code reported no models");
				return models;
			}
			throw new Error("Claude Code exited before reporting its models");
		} finally {
			clearTimeout(timer);
			proc.kill();
		}
	}

	protected async invocation({ req, sessionId, mcp }: RunContext): Promise<Invocation> {
		const flags = await this.probeFlags();
		const args = [
			"-p",
			"--input-format", "stream-json",
			"--output-format", "stream-json",
			"--verbose",
			// v1 policy: headless harnesses auto-approve tool use inside the chosen folder.
			"--permission-mode", "bypassPermissions",
			// Strict mode keeps a disabled server from coming back through the user's config.
			"--strict-mcp-config", "--mcp-config", JSON.stringify(claudeMcpConfig(mcp)),
		];
		if (flags.partialMessages) args.push("--include-partial-messages");
		if (flags.thinkingDisplay) args.push("--thinking-display", "summarized");
		if (req.model && req.model !== "default") args.push("--model", req.model);
		if (req.effort) args.push("--effort", req.effort);
		if (sessionId) args.push("--resume", sessionId);

		const message = { type: "user", message: { role: "user", content: [{ type: "text", text: req.prompt }] } };
		return { args, stdin: `${JSON.stringify(message)}\n` };
	}

	protected createMapper() {
		return new ClaudeStreamMapper();
	}

	/** Probed once per app run. */
	private probeFlags(): Promise<ClaudeFlags> {
		this.flags ??= (async () => {
			const bin = await this.requireBin();
			const quiet = { stdout: "", stderr: "" };
			const [help, probe] = await Promise.all([
				capture([bin, "-p", "--help"], { timeoutMs: 10_000 }).catch(() => quiet),
				// `--thinking-display` is hidden from --help; a bad value is rejected only if the flag exists.
				capture([bin, "-p", "--thinking-display", "__probe__", "x"], { timeoutMs: 10_000 }).catch(() => quiet),
			]);
			const probeText = `${probe.stdout}${probe.stderr}`;
			return {
				partialMessages: help.stdout.includes("--include-partial-messages"),
				thinkingDisplay: /summarized|display|invalid/i.test(probeText) && !/unknown option/i.test(probeText),
			};
		})();
		this.flags.catch(() => (this.flags = undefined));
		return this.flags;
	}
}
