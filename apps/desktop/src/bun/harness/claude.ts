import type { ChatEvent, HarnessInfo, ModelInfo } from "../../shared/harness";
import { runJsonCli } from "./cli-run";
import {
	asArray,
	asRecord,
	asString,
	capture,
	errorMessage,
	harnessEnv,
	jsonLines,
	which,
} from "./process";
import { effortOption, type HarnessAdapter, type RunContext } from "./types";

const MODEL_PROBE_TIMEOUT_MS = 25_000;

/**
 * Translates Claude Code's `--output-format stream-json` events into `ChatEvent`s.
 * Pure and stateful per turn, so it can be tested against captured streams.
 */
export class ClaudeStreamMapper {
	private blocks = new Map<number, { kind: "text" | "thinking" | "tool"; id: string; name?: string; json: string }>();
	private streamed = new Set<string>();
	private emittedTools = new Set<string>();
	private messageId = "";

	map(raw: unknown): ChatEvent[] {
		const event = asRecord(raw);
		// Sub-agent internals carry a parent id; keep the thread to the main agent.
		if (event.parent_tool_use_id) return [];

		switch (event.type) {
			case "system":
				return event.subtype === "init" && asString(event.session_id)
					? [{ type: "session", sessionId: event.session_id as string }]
					: [];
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
		switch (event.type) {
			case "message_start": {
				this.messageId = asString(asRecord(event.message).id) ?? this.messageId;
				this.streamed.add(this.messageId);
				this.blocks.clear();
				return [];
			}
			case "content_block_start": {
				const block = asRecord(event.content_block);
				if (block.type === "text") this.blocks.set(index, { kind: "text", id: `${this.messageId}:${index}`, json: "" });
				else if (block.type === "thinking") this.blocks.set(index, { kind: "thinking", id: `${this.messageId}:${index}`, json: "" });
				else if (block.type === "tool_use")
					this.blocks.set(index, { kind: "tool", id: asString(block.id) ?? `${this.messageId}:${index}`, name: asString(block.name), json: "" });
				return [];
			}
			case "content_block_delta": {
				const block = this.blocks.get(index);
				const delta = asRecord(event.delta);
				if (!block) return [];
				if (delta.type === "text_delta" && block.kind === "text" && asString(delta.text))
					return [{ type: "text-delta", id: block.id, delta: delta.text as string }];
				if (delta.type === "thinking_delta" && block.kind === "thinking" && asString(delta.thinking))
					return [{ type: "reasoning-delta", id: block.id, delta: delta.thinking as string }];
				if (delta.type === "input_json_delta" && block.kind === "tool") block.json += asString(delta.partial_json) ?? "";
				return [];
			}
			case "content_block_stop": {
				const block = this.blocks.get(index);
				if (!block || block.kind !== "tool" || this.emittedTools.has(block.id)) return [];
				this.emittedTools.add(block.id);
				let input: unknown = {};
				try {
					input = block.json ? JSON.parse(block.json) : {};
				} catch {
					input = { raw: block.json };
				}
				return [{ type: "tool-call", id: block.id, name: block.name ?? "tool", input }];
			}
			default:
				return [];
		}
	}

	/** Complete assistant messages: the source of truth when partial streaming is unavailable. */
	private assistantMessage(message: Record<string, unknown>): ChatEvent[] {
		const id = asString(message.id) ?? "";
		const streamed = this.streamed.has(id);
		const out: ChatEvent[] = [];
		asArray(message.content).forEach((raw, index) => {
			const block = asRecord(raw);
			if (block.type === "tool_use") {
				const toolId = asString(block.id) ?? `${id}:${index}`;
				if (this.emittedTools.has(toolId)) return;
				this.emittedTools.add(toolId);
				out.push({ type: "tool-call", id: toolId, name: asString(block.name) ?? "tool", input: block.input ?? {} });
			} else if (!streamed && block.type === "text" && asString(block.text)) {
				out.push({ type: "text-delta", id: `${id}:${index}`, delta: block.text as string });
			} else if (!streamed && block.type === "thinking" && asString(block.thinking)) {
				out.push({ type: "reasoning-delta", id: `${id}:${index}`, delta: block.thinking as string });
			}
		});
		return out;
	}

	private toolResults(message: Record<string, unknown>): ChatEvent[] {
		const out: ChatEvent[] = [];
		for (const raw of asArray(message.content)) {
			const block = asRecord(raw);
			if (block.type !== "tool_result" || !asString(block.tool_use_id)) continue;
			out.push({
				type: "tool-result",
				id: block.tool_use_id as string,
				output: flattenToolContent(block.content),
				isError: block.is_error === true,
			});
		}
		return out;
	}

	private result(event: Record<string, unknown>): ChatEvent[] {
		if (event.is_error === true || (asString(event.subtype) && event.subtype !== "success")) {
			const detail = asString(event.result) ?? asArray(event.errors).map(String).join("\n");
			return [{ type: "error", message: detail || `Claude Code ended with ${String(event.subtype)}` }];
		}
		return [{ type: "finish" }];
	}
}

function flattenToolContent(content: unknown): string {
	if (typeof content === "string") return content;
	return asArray(content)
		.map((part) => asString(asRecord(part).text) ?? "")
		.filter(Boolean)
		.join("\n");
}

export function parseClaudeModels(models: unknown): ModelInfo[] {
	return asArray(models).flatMap((raw): ModelInfo[] => {
		const model = asRecord(raw);
		const id = asString(model.value);
		if (!id) return [];
		const efforts = model.supportsEffort === true ? asArray(model.supportedEffortLevels).filter((e): e is string => typeof e === "string") : [];
		return [
			{
				id,
				label: asString(model.displayName) ?? id,
				description: asString(model.description),
				efforts: efforts.map((e) => effortOption(e)),
				isDefault: id === "default",
			},
		];
	});
}

export class ClaudeAdapter implements HarnessAdapter {
	readonly id = "claude" as const;
	readonly name = "Claude Code";
	private flags: Promise<{ partialMessages: boolean; thinkingDisplay: boolean }> | undefined;

	async detect(): Promise<HarnessInfo> {
		const bin = await which("claude");
		if (!bin) return { id: this.id, name: this.name, installed: false, error: "`claude` was not found on PATH" };
		const { stdout } = await capture([bin, "--version"], { timeoutMs: 10_000 }).catch(() => ({ stdout: "" }));
		return { id: this.id, name: this.name, installed: true, version: stdout.trim().split(" ")[0] || undefined };
	}

	/**
	 * Claude Code has no `models` subcommand, but its stream-json control channel answers
	 * `initialize` with the live model list (including supported effort levels).
	 */
	async listModels(): Promise<ModelInfo[]> {
		const bin = await which("claude");
		if (!bin) throw new Error("`claude` was not found on PATH");
		const proc = Bun.spawn(
			[bin, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"],
			{ env: await harnessEnv(), stdin: "pipe", stdout: "pipe", stderr: "ignore" },
		);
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

	/** Optional flags differ between builds; passing an unknown one aborts the turn, so probe. */
	private probeFlags() {
		this.flags ??= (async () => {
			const bin = await which("claude");
			if (!bin) return { partialMessages: false, thinkingDisplay: false };
			const help = await capture([bin, "-p", "--help"], { timeoutMs: 10_000 }).catch(() => ({ stdout: "", stderr: "" }));
			// `--thinking-display` is hidden from --help; a bad value is rejected only if the flag exists.
			const probe = await capture([bin, "-p", "--thinking-display", "__probe__", "x"], { timeoutMs: 10_000 }).catch(() => ({ stdout: "", stderr: "" }));
			const probeText = `${probe.stdout}${probe.stderr}`;
			return {
				partialMessages: help.stdout.includes("--include-partial-messages"),
				thinkingDisplay: /summarized|display|invalid/i.test(probeText) && !/unknown option/i.test(probeText),
			};
		})();
		return this.flags;
	}

	async run(ctx: RunContext): Promise<void> {
		const { req } = ctx;
		const bin = await which("claude");
		if (!bin) return ctx.emit({ type: "error", message: "`claude` was not found on PATH" });
		const flags = await this.probeFlags();

		const args = [
			bin,
			"-p",
			"--input-format", "stream-json",
			"--output-format", "stream-json",
			"--verbose",
			// v1 policy: headless harnesses auto-approve tool use inside the chosen folder.
			"--permission-mode", "bypassPermissions",
		];
		if (flags.partialMessages) args.push("--include-partial-messages");
		if (flags.thinkingDisplay) args.push("--thinking-display", "summarized");
		if (req.model && req.model !== "default") args.push("--model", req.model);
		if (req.effort) args.push("--effort", req.effort);
		if (ctx.sessionId) args.push("--resume", ctx.sessionId);
		// Strict mode prevents a disabled desktop server being reintroduced by user config.
		const config = { mcpServers: Object.fromEntries(ctx.mcp.map((server) => [server.name, { type: "stdio", command: server.command, args: server.args }])) };
		args.push("--strict-mcp-config", "--mcp-config", JSON.stringify(config));

		const mapper = new ClaudeStreamMapper();
		try {
			await runJsonCli({
				cmd: args,
				cwd: req.cwd,
				stdin: `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: req.prompt }] } })}\n`,
				signal: ctx.signal,
				map: (raw) => mapper.map(raw),
				emit: ctx.emit,
			});
		} catch (error) {
			ctx.emit({ type: "error", message: errorMessage(error) });
		}
	}
}
