import type { ChatEvent, ModelInfo } from "../../shared/harness";
import { CliHarness, effortOption, type RunContext } from "./adapter";
import { codexMcpConfig } from "./mcp/config";
import { JsonRpcProcess, type Notification } from "./transport/json-rpc";
import { TurnTracker } from "./turn-tracker";
import { asArray, asRecord, asString, asStrings } from "./util/json";

/** Translates `codex app-server` notifications for one thread into `ChatEvent`s. */
export class CodexNotificationMapper {
	private turn = new TurnTracker();

	map({ method, params }: Notification): ChatEvent[] {
		switch (method) {
			case "item/agentMessage/delta":
			case "item/reasoning/summaryTextDelta":
			case "item/reasoning/textDelta": {
				const id = asString(params.itemId);
				const delta = asString(params.delta);
				if (!id || !delta) return [];
				this.turn.markStreamed(id);
				return [{ type: method === "item/agentMessage/delta" ? "text-delta" : "reasoning-delta", id, delta }];
			}
			case "item/started": {
				const call = toolCall(asRecord(params.item));
				return call ? this.turn.toolCall(call.id, call.name, call.input) : [];
			}
			case "item/completed":
				return this.itemCompleted(asRecord(params.item));
			case "turn/completed": {
				const turn = asRecord(params.turn);
				if (turn.status !== "failed") return [{ type: "finish" }];
				return [{ type: "error", message: asString(asRecord(turn.error).message) ?? "The Codex turn failed" }];
			}
			default:
				return [];
		}
	}

	private itemCompleted(item: Record<string, unknown>): ChatEvent[] {
		const id = asString(item.id);
		if (!id) return [];
		const streamed = this.turn.wasStreamed(id);

		if (item.type === "agentMessage") {
			const text = asString(item.text);
			return text && !streamed ? [{ type: "text-delta", id, delta: text }] : [];
		}
		if (item.type === "reasoning") {
			const text = asStrings([...asArray(item.summary), ...asArray(item.content)]).join("\n\n");
			return text && !streamed ? [{ type: "reasoning-delta", id, delta: text }] : [];
		}

		const call = toolCall(item);
		if (!call) return [];
		return [...this.turn.toolCall(call.id, call.name, call.input), toolResult(id, item)];
	}
}

/** The tool call an item stands for, or `null` for items that are not tool calls. */
function toolCall(item: Record<string, unknown>): { id: string; name: string; input: unknown } | null {
	const id = asString(item.id);
	if (!id) return null;
	switch (item.type) {
		case "commandExecution":
			return { id, name: "shell", input: { command: item.command } };
		case "fileChange":
			return { id, name: "apply_patch", input: { changes: item.changes } };
		case "mcpToolCall":
			return { id, name: `${asString(item.server) ?? "mcp"}.${asString(item.tool) ?? "tool"}`, input: item.arguments ?? {} };
		case "dynamicToolCall":
			return { id, name: asString(item.tool) ?? "tool", input: item.arguments ?? {} };
		case "webSearch":
			return { id, name: "web_search", input: { query: item.query } };
		default:
			return null;
	}
}

function toolResult(id: string, item: Record<string, unknown>): ChatEvent {
	const failed = item.status === "failed" || item.status === "declined";
	switch (item.type) {
		case "commandExecution": {
			const nonZero = typeof item.exitCode === "number" && item.exitCode !== 0;
			return { type: "tool-result", id, output: asString(item.aggregatedOutput) ?? "", isError: failed || nonZero };
		}
		case "mcpToolCall": {
			const error = asString(asRecord(item.error).message);
			const content = asArray(asRecord(item.result).content).map((part) => asString(asRecord(part).text) ?? JSON.stringify(part));
			return { type: "tool-result", id, output: error ?? content.join("\n"), isError: Boolean(error) || item.status === "failed" };
		}
		case "fileChange":
			return { type: "tool-result", id, output: item.changes ?? "", isError: failed };
		default:
			return { type: "tool-result", id, output: item.contentItems ?? item.result ?? "", isError: item.success === false || item.status === "failed" };
	}
}

/**
 * One `codex app-server` process serves every chat: threads are Codex's conversation
 * unit, so the process is long-lived and started on first use.
 */
class CodexServer {
	/** Threads this process already knows; others need `thread/resume` first. */
	readonly threads = new Set<string>();

	private constructor(readonly rpc: JsonRpcProcess) {}

	static async start(bin: string): Promise<CodexServer> {
		const rpc = await JsonRpcProcess.spawn([bin, "app-server"]);
		// Runs never ask for approval (`approvalPolicy: never`); any request is refused.
		await rpc.request("initialize", { clientInfo: { name: "vulcanus-desktop", version: "0.0.1" } });
		rpc.notify("initialized");
		return new CodexServer(rpc);
	}
}

export class CodexAdapter extends CliHarness {
	readonly id = "codex" as const;
	readonly name = "Codex";
	readonly restartOnMcpChange = true;
	protected readonly bin = "codex";
	private server: Promise<CodexServer> | undefined;

	/** Asks Codex's app-server for the models available to the signed-in account. */
	async listModels(): Promise<ModelInfo[]> {
		const { rpc } = await this.connect();
		const models: ModelInfo[] = [];
		let cursor: string | undefined;
		do {
			const page = await rpc.request("model/list", cursor ? { cursor } : {});
			for (const raw of asArray(page.data)) {
				const model = asRecord(raw);
				const id = asString(model.id) ?? asString(model.model);
				if (!id || model.hidden === true) continue;
				models.push({
					id,
					label: asString(model.displayName) ?? id,
					description: asString(model.description),
					efforts: asArray(model.supportedReasoningEfforts).flatMap((raw) => {
						const option = asRecord(raw);
						const effort = asString(option.reasoningEffort);
						return effort ? [effortOption(effort, asString(option.description))] : [];
					}),
					defaultEffort: asString(model.defaultReasoningEffort),
					isDefault: model.isDefault === true,
				});
			}
			cursor = asString(page.nextCursor);
		} while (cursor);
		if (models.length === 0) throw new Error("Codex reported no models. Sign in with `codex login`.");
		return models;
	}

	async run({ req, sessionId, mcp, signal, emit }: RunContext): Promise<void> {
		const server = await this.connect();
		const { rpc } = server;
		// v1 policy: headless harnesses auto-approve everything inside the chosen folder.
		const settings = {
			cwd: req.cwd,
			...(req.model ? { model: req.model } : {}),
			approvalPolicy: "never",
			sandbox: "danger-full-access",
			config: codexMcpConfig(mcp),
		};

		let threadId = sessionId;
		if (threadId && !server.threads.has(threadId)) {
			// The app-server restarted since this chat began; reattach the stored thread.
			await rpc.request("thread/resume", { threadId, ...settings }).catch(() => undefined);
			server.threads.add(threadId);
		}
		if (!threadId) {
			const started = await rpc.request("thread/start", settings);
			threadId = asString(asRecord(started.thread).id);
			if (!threadId) throw new Error("Codex did not return a thread id");
			server.threads.add(threadId);
			emit({ type: "session", sessionId: threadId });
		}

		const mapper = new CodexNotificationMapper();
		const { promise: turnEnded, resolve: endTurn } = Promise.withResolvers<void>();
		const unsubscribe = rpc.subscribe((note) => {
			if (asString(note.params.threadId) !== threadId) return;
			for (const event of mapper.map(note)) {
				emit(event);
				if (event.type === "finish" || event.type === "error") endTurn();
			}
		});

		let turnId: string | undefined;
		const interrupt = () => {
			if (turnId) void rpc.request("turn/interrupt", { threadId, turnId }).catch(() => undefined);
		};
		signal.addEventListener("abort", interrupt, { once: true });
		try {
			const turn = await rpc.request("turn/start", {
				threadId,
				input: [{ type: "text", text: req.prompt, text_elements: [] }],
				cwd: req.cwd,
				approvalPolicy: "never",
				...(req.model ? { model: req.model } : {}),
				...(req.effort ? { effort: req.effort } : {}),
			});
			turnId = asString(asRecord(turn.turn).id);
			if (signal.aborted) interrupt();
			// A crashed app-server never completes the turn; fail instead of waiting forever.
			await Promise.race([turnEnded, rpc.closed.then((reason) => Promise.reject(reason))]);
		} finally {
			unsubscribe();
			signal.removeEventListener("abort", interrupt);
		}
	}

	dispose() {
		void this.server?.then(({ rpc }) => rpc.kill()).catch(() => undefined);
	}

	/** The shared app-server, started on first use and again after it stops. */
	private connect(): Promise<CodexServer> {
		if (!this.server) {
			const attempt = this.requireBin().then((bin) => CodexServer.start(bin));
			const forget = () => {
				if (this.server === attempt) this.server = undefined;
			};
			this.server = attempt;
			attempt.then(({ rpc }) => rpc.closed.then(forget), forget);
		}
		return this.server;
	}
}
