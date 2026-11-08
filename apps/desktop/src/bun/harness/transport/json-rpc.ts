import type { Subprocess } from "bun";
import { basename } from "node:path";
import { errorMessage } from "../../../shared/errors";
import { harnessEnv } from "../util/env";
import { asRecord, asString } from "../util/json";
import { stderrTail } from "../util/process";
import { jsonLines } from "./json-lines";

export interface Notification {
	method: string;
	params: Record<string, unknown>;
}

const REQUEST_TIMEOUT_MS = 30_000;
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

/**
 * JSON-RPC over a long-lived child process' stdio, one message per line. This is how
 * `codex app-server` talks (and ACP agents too). Messages omit the `"jsonrpc": "2.0"` member,
 * as Codex's framing does.
 */
export class JsonRpcProcess {
	private nextId = 1;
	private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
	private listeners = new Set<(note: Notification) => void>();
	private closeReason: Error | undefined;
	/** Resolves once, with the reason, when the process stops. Never rejects. */
	readonly closed: Promise<Error>;

	/**
	 * Answers requests the process sends to us (approvals, elicitations...). Without a
	 * handler every such request is refused.
	 */
	onRequest?: (method: string, params: Record<string, unknown>) => unknown;

	private constructor(
		private readonly proc: Subprocess<"pipe", "pipe", "pipe">,
		label: string,
	) {
		const stderr = stderrTail(proc.stderr);
		void this.read();
		this.closed = proc.exited.then(() => {
			const reason = new Error(stderr() || `${label} exited`);
			this.closeReason = reason;
			for (const waiter of this.pending.values()) waiter.reject(reason);
			this.pending.clear();
			return reason;
		});
	}

	static async spawn(cmd: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): Promise<JsonRpcProcess> {
		const proc = Bun.spawn(cmd, {
			cwd: opts.cwd,
			env: await harnessEnv(opts.env),
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		});
		return new JsonRpcProcess(proc, basename(cmd[0] ?? "process"));
	}

	get isClosed(): boolean {
		return this.closeReason !== undefined;
	}

	request<T = Record<string, unknown>>(method: string, params: unknown = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
		if (this.closeReason) return Promise.reject(this.closeReason);
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`Request timed out: ${method}`));
			}, timeoutMs);
			this.pending.set(id, {
				resolve: (value) => (clearTimeout(timer), resolve(asRecord(value) as T)),
				reject: (error) => (clearTimeout(timer), reject(error)),
			});
			this.send({ id, method, params });
		});
	}

	notify(method: string, params?: unknown) {
		this.send(params === undefined ? { method } : { method, params });
	}

	/** Listens to every notification. Returns an unsubscribe function. */
	subscribe(listener: (note: Notification) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	kill() {
		this.proc.kill();
	}

	private send(message: unknown) {
		if (this.closeReason) return;
		this.proc.stdin.write(`${JSON.stringify(message)}\n`);
		void this.proc.stdin.flush();
	}

	private async read() {
		for await (const raw of jsonLines(this.proc.stdout)) {
			const message = asRecord(raw);
			const { id } = message;
			const method = asString(message.method);
			if (method && id !== undefined) void this.answer(id, method, asRecord(message.params));
			else if (method) this.dispatch({ method, params: asRecord(message.params) });
			else if (typeof id === "number") this.settle(id, message);
		}
	}

	private dispatch(note: Notification) {
		for (const listener of this.listeners) listener(note);
	}

	private settle(id: number, message: Record<string, unknown>) {
		const waiter = this.pending.get(id);
		if (!waiter) return;
		this.pending.delete(id);
		if (message.error) waiter.reject(new Error(asString(asRecord(message.error).message) ?? "Request failed"));
		else waiter.resolve(message.result);
	}

	private async answer(id: unknown, method: string, params: Record<string, unknown>) {
		if (!this.onRequest) {
			return this.send({ id, error: { code: METHOD_NOT_FOUND, message: `Unsupported request: ${method}` } });
		}
		try {
			this.send({ id, result: (await this.onRequest(method, params)) ?? {} });
		} catch (error) {
			this.send({ id, error: { code: INTERNAL_ERROR, message: errorMessage(error) } });
		}
	}
}
