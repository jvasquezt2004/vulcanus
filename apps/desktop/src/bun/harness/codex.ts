import type { ChatEvent, HarnessInfo, ModelInfo } from "../../shared/harness";
import { asArray, asRecord, asString, capture, chunks, errorMessage, harnessEnv, jsonLines, tail, which } from "./process";
import { effortOption, type HarnessAdapter, type RunContext } from "./types";

type Notification = { method: string; params: Record<string, unknown> };

const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Minimal JSON-RPC client for `codex app-server` over stdio. One process serves every
 * chat: threads are Codex's conversation unit, so the process is long-lived.
 */
class CodexAppServer {
	private proc: ReturnType<typeof Bun.spawn>;
	private nextId = 1;
	private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
	private listeners = new Set<(n: Notification) => void>();
	private stderr = "";
	/** Threads this process already knows; others need `thread/resume` first. */
	readonly threads = new Set<string>();
	closed = false;
	onClose?: () => void;

	private constructor(proc: ReturnType<typeof Bun.spawn>) {
		this.proc = proc;
	}

	static async start(bin: string): Promise<CodexAppServer> {
		const proc = Bun.spawn([bin, "app-server"], {
			env: await harnessEnv(),
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		});
		const server = new CodexAppServer(proc);
		void server.readStdout();
		void (async () => {
			for await (const chunk of chunks(proc.stderr as ReadableStream<Uint8Array>)) {
				server.stderr = (server.stderr + new TextDecoder().decode(chunk)).slice(-4000);
			}
		})();
		void proc.exited.then(() => server.close(new Error(tail(server.stderr) || "codex app-server exited")));

		await server.request("initialize", { clientInfo: { name: "vulcanus-desktop", version: "0.0.1" } });
		server.notify("initialized");
		return server;
	}

	private async readStdout() {
		for await (const raw of jsonLines(this.proc.stdout as ReadableStream<Uint8Array>)) {
			const message = asRecord(raw);
			const id = message.id;
			const method = asString(message.method);

			if (method && id !== undefined) {
				// Server-initiated request (approvals, elicitations). Runs are auto-approve
				// (`approvalPolicy: never`), so anything arriving here is unexpected: refuse it.
				this.send({ id, error: { code: -32601, message: `Unsupported request: ${method}` } });
			} else if (method) {
				const note = { method, params: asRecord(message.params) };
				for (const listener of this.listeners) listener(note);
			} else if (typeof id === "number") {
				const waiter = this.pending.get(id);
				if (!waiter) continue;
				this.pending.delete(id);
				if (message.error) waiter.reject(new Error(asString(asRecord(message.error).message) ?? "Codex request failed"));
				else waiter.resolve(message.result);
			}
		}
	}

	private send(message: unknown) {
		const sink = this.proc.stdin as import("bun").FileSink;
		sink.write(`${JSON.stringify(message)}\n`);
		void sink.flush();
	}

	notify(method: string, params?: unknown) {
		this.send(params === undefined ? { method } : { method, params });
	}

	request<T = Record<string, unknown>>(method: string, params: unknown = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
		if (this.closed) return Promise.reject(new Error("codex app-server is not running"));
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`Codex request timed out: ${method}`));
			}, timeoutMs);
			this.pending.set(id, {
				resolve: (value) => (clearTimeout(timer), resolve(asRecord(value) as T)),
				reject: (error) => (clearTimeout(timer), reject(error)),
			});
			this.send({ id, method, params });
		});
	}

	subscribe(listener: (n: Notification) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private close(reason: Error) {
		if (this.closed) return;
		this.closed = true;
		for (const waiter of this.pending.values()) waiter.reject(reason);
		this.pending.clear();
		// Wake active runs so they can fail instead of waiting forever.
		for (const listener of this.listeners) listener({ method: "__closed__", params: { message: reason.message } });
		this.onClose?.();
	}

	kill() {
		this.proc.kill();
	}
}

/** Translates `codex app-server` thread notifications into `ChatEvent`s for one thread. */
export class CodexNotificationMapper {
	private started = new Set<string>();
	private streamed = new Set<string>();

	map({ method, params }: Notification): ChatEvent[] {
		switch (method) {
			case "item/agentMessage/delta":
			case "item/reasoning/summaryTextDelta":
			case "item/reasoning/textDelta": {
				const id = asString(params.itemId);
				const delta = asString(params.delta);
				if (!id || !delta) return [];
				this.streamed.add(id);
				return [{ type: method === "item/agentMessage/delta" ? "text-delta" : "reasoning-delta", id, delta }];
			}
			case "item/started":
				return this.itemStarted(asRecord(params.item));
			case "item/completed":
				return this.itemCompleted(asRecord(params.item));
			case "turn/completed": {
				const turn = asRecord(params.turn);
				if (turn.status === "failed") {
					const message = asString(asRecord(turn.error).message) ?? "The Codex turn failed";
					return [{ type: "error", message }];
				}
				return [{ type: "finish" }];
			}
			case "__closed__":
				return [{ type: "error", message: asString(params.message) ?? "codex app-server stopped" }];
			default:
				return [];
		}
	}

	private toolCall(item: Record<string, unknown>): ChatEvent | null {
		const id = asString(item.id);
		if (!id) return null;
		switch (item.type) {
			case "commandExecution":
				return { type: "tool-call", id, name: "shell", input: { command: item.command } };
			case "fileChange":
				return { type: "tool-call", id, name: "apply_patch", input: { changes: item.changes } };
			case "mcpToolCall":
				return { type: "tool-call", id, name: `${asString(item.server) ?? "mcp"}.${asString(item.tool) ?? "tool"}`, input: item.arguments ?? {} };
			case "dynamicToolCall":
				return { type: "tool-call", id, name: asString(item.tool) ?? "tool", input: item.arguments ?? {} };
			case "webSearch":
				return { type: "tool-call", id, name: "web_search", input: { query: item.query } };
			default:
				return null;
		}
	}

	private itemStarted(item: Record<string, unknown>): ChatEvent[] {
		const call = this.toolCall(item);
		if (!call || this.started.has(call.type === "tool-call" ? call.id : "")) return [];
		this.started.add((call as { id: string }).id);
		return [call];
	}

	private itemCompleted(item: Record<string, unknown>): ChatEvent[] {
		const id = asString(item.id);
		if (!id) return [];
		const out: ChatEvent[] = [];

		if (item.type === "agentMessage") {
			const text = asString(item.text);
			if (text && !this.streamed.has(id)) out.push({ type: "text-delta", id, delta: text });
			return out;
		}
		if (item.type === "reasoning") {
			const text = [...asArray(item.summary), ...(this.streamed.has(id) ? [] : asArray(item.content))].filter((p) => typeof p === "string").join("\n\n");
			if (text && !this.streamed.has(id)) out.push({ type: "reasoning-delta", id, delta: text });
			return out;
		}

		const call = this.toolCall(item);
		if (!call) return [];
		if (!this.started.has(id)) {
			this.started.add(id);
			out.push(call);
		}
		switch (item.type) {
			case "commandExecution": {
				const failed = item.status === "failed" || item.status === "declined" || (typeof item.exitCode === "number" && item.exitCode !== 0);
				out.push({ type: "tool-result", id, output: asString(item.aggregatedOutput) ?? "", isError: failed });
				break;
			}
			case "mcpToolCall": {
				const error = asString(asRecord(item.error).message);
				const content = asArray(asRecord(item.result).content)
					.map((part) => asString(asRecord(part).text) ?? JSON.stringify(part))
					.join("\n");
				out.push({ type: "tool-result", id, output: error ?? content, isError: Boolean(error) || item.status === "failed" });
				break;
			}
			case "fileChange":
				out.push({ type: "tool-result", id, output: item.changes ?? "", isError: item.status === "failed" || item.status === "declined" });
				break;
			default:
				out.push({ type: "tool-result", id, output: item.contentItems ?? item.result ?? "", isError: item.success === false || item.status === "failed" });
		}
		return out;
	}
}

export class CodexAdapter implements HarnessAdapter {
	readonly id = "codex" as const;
	readonly name = "Codex";
	private server: Promise<CodexAppServer> | undefined;

	private async connect(): Promise<CodexAppServer> {
		if (!this.server) {
			const attempt = (async () => {
				const bin = await which("codex");
				if (!bin) throw new Error("`codex` was not found on PATH");
				const server = await CodexAppServer.start(bin);
				server.onClose = () => {
					if (this.server === attempt) this.server = undefined;
				};
				return server;
			})();
			this.server = attempt;
			attempt.catch(() => {
				if (this.server === attempt) this.server = undefined;
			});
		}
		return this.server;
	}

	async detect(): Promise<HarnessInfo> {
		const bin = await which("codex");
		if (!bin) return { id: this.id, name: this.name, installed: false, error: "`codex` was not found on PATH" };
		const { stdout } = await capture([bin, "--version"], { timeoutMs: 10_000 }).catch(() => ({ stdout: "" }));
		return { id: this.id, name: this.name, installed: true, version: stdout.trim().replace(/^codex(-cli)?\s*/i, "") || undefined };
	}

	/** Asks Codex's app-server for the models available to the signed-in account. */
	async listModels(): Promise<ModelInfo[]> {
		const server = await this.connect();
		const models: ModelInfo[] = [];
		let cursor: string | undefined;
		do {
			const page = await server.request("model/list", cursor ? { cursor } : {});
			for (const raw of asArray(page.data)) {
				const model = asRecord(raw);
				const id = asString(model.id) ?? asString(model.model);
				if (!id || model.hidden === true) continue;
				models.push({
					id,
					label: asString(model.displayName) ?? id,
					description: asString(model.description),
					efforts: asArray(model.supportedReasoningEfforts).flatMap((option) => {
						const effort = asString(asRecord(option).reasoningEffort);
						return effort ? [effortOption(effort, asString(asRecord(option).description))] : [];
					}),
					defaultEffort: asString(model.defaultReasoningEffort),
					isDefault: model.isDefault === true,
				});
			}
			cursor = asString(page.nextCursor) ?? undefined;
		} while (cursor);
		if (models.length === 0) throw new Error("Codex reported no models. Sign in with `codex login`.");
		return models;
	}

	async run(ctx: RunContext): Promise<void> {
		const { req } = ctx;
		let unsubscribe = () => {};
		try {
			const server = await this.connect();
			const config = { mcp_servers: Object.fromEntries([
				...ctx.disabledMcp.map((mcp) => [mcp.name, { command: mcp.command, args: mcp.args, enabled: false }]),
				...ctx.mcp.map((mcp) => [mcp.name, { command: mcp.command, args: mcp.args, enabled: true }]),
			]) };
			// v1 policy: headless harnesses auto-approve everything inside the chosen folder.
			const thread = {
				cwd: req.cwd,
				...(req.model ? { model: req.model } : {}),
				approvalPolicy: "never",
				sandbox: "danger-full-access",
				config,
			};

			let threadId = ctx.sessionId;
			if (threadId && !server.threads.has(threadId)) {
				// The app-server restarted since this chat began; reattach the stored thread.
				await server.request("thread/resume", { threadId, ...thread }).catch(() => undefined);
				server.threads.add(threadId);
			}
			if (!threadId) {
				const started = await server.request("thread/start", thread);
				threadId = asString(asRecord(started.thread).id);
				if (!threadId) throw new Error("Codex did not return a thread id");
				server.threads.add(threadId);
				ctx.emit({ type: "session", sessionId: threadId });
			}

			const mapper = new CodexNotificationMapper();
			let turnId: string | undefined;
			const finished = new Promise<void>((resolve) => {
				unsubscribe = server.subscribe((note) => {
					if (note.method !== "__closed__" && asString(note.params.threadId) !== threadId) return;
					for (const event of mapper.map(note)) {
						ctx.emit(event);
						if (event.type === "finish" || event.type === "error") {
							unsubscribe();
							resolve();
						}
					}
				});
			});

			const interrupt = () => {
				if (turnId) void server.request("turn/interrupt", { threadId, turnId }).catch(() => undefined);
			};
			ctx.signal.addEventListener("abort", interrupt, { once: true });

			const turn = await server.request("turn/start", {
				threadId,
				input: [{ type: "text", text: req.prompt, text_elements: [] }],
				cwd: req.cwd,
				approvalPolicy: "never",
				...(req.model ? { model: req.model } : {}),
				...(req.effort ? { effort: req.effort } : {}),
			});
			turnId = asString(asRecord(turn.turn).id);
			if (ctx.signal.aborted) interrupt();

			await finished;
			ctx.signal.removeEventListener("abort", interrupt);
		} catch (error) {
			unsubscribe();
			ctx.emit({ type: "error", message: errorMessage(error) });
		}
	}

	dispose() {
		void this.server?.then((server) => server.kill()).catch(() => undefined);
	}
}
