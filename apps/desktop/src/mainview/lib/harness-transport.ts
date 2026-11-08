import type { ChatTransport, UIMessage, UIMessageChunk } from "ai";
import { errorMessage } from "../../shared/errors";
import type { ChatEvent, HarnessId } from "../../shared/harness";
import { api, onChatEvent } from "./rpc";

export interface RunConfig {
	harness: HarnessId;
	cwd: string | null;
	model?: string;
	effort?: string;
}

/**
 * Turns the normalized harness event stream into AI SDK UI message chunks, closing the
 * open text/reasoning part whenever the kind of content changes.
 */
export class ChunkMapper {
	private started = false;
	private warnings = 0;
	private open: { kind: "text" | "reasoning"; id: string } | null = null;

	push(event: ChatEvent): UIMessageChunk[] {
		const out: UIMessageChunk[] = [];
		if (!this.started) {
			this.started = true;
			out.push({ type: "start" }, { type: "start-step" });
		}

		switch (event.type) {
			case "text-delta":
			case "reasoning-delta": {
				const kind = event.type === "text-delta" ? "text" : "reasoning";
				if (this.open && (this.open.kind !== kind || this.open.id !== event.id)) this.closeOpen(out);
				if (!this.open) {
					this.open = { kind, id: event.id };
					out.push({ type: `${kind}-start`, id: event.id });
				}
				out.push({ type: `${kind}-delta`, id: event.id, delta: event.delta });
				break;
			}
			case "tool-call":
				this.closeOpen(out);
				out.push({ type: "tool-input-available", toolCallId: event.id, toolName: event.name, input: event.input, dynamic: true });
				break;
			case "tool-result":
				if (event.isError) {
					out.push({ type: "tool-output-error", toolCallId: event.id, errorText: stringify(event.output), dynamic: true });
				} else {
					out.push({ type: "tool-output-available", toolCallId: event.id, output: event.output, dynamic: true });
				}
				break;
			case "warning": {
				// Each warning is its own text part; a shared id would merge them.
				const id = `warning:${this.warnings++}`;
				this.closeOpen(out);
				out.push(
					{ type: "text-start", id },
					{ type: "text-delta", id, delta: `Warning: ${event.message}\n\n` },
					{ type: "text-end", id },
				);
				break;
			}
			case "finish":
				this.closeOpen(out);
				out.push({ type: "finish-step" }, { type: "finish" });
				break;
			case "error":
				this.closeOpen(out);
				out.push({ type: "error", errorText: event.message });
				break;
			case "session":
				break;
		}
		return out;
	}

	private closeOpen(out: UIMessageChunk[]) {
		if (!this.open) return;
		out.push({ type: `${this.open.kind}-end`, id: this.open.id });
		this.open = null;
	}
}

export function stringify(value: unknown): string {
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value, null, 2) ?? "";
	} catch {
		return String(value);
	}
}

function lastUserText(messages: UIMessage[]): string {
	const message = messages.filter((m) => m.role === "user").at(-1);
	return (message?.parts ?? [])
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n")
		.trim();
}

/** `useChat` transport that runs each turn on the selected coding harness via the Bun process. */
export class HarnessTransport implements ChatTransport<UIMessage> {
	constructor(private readonly config: () => RunConfig) {}

	async sendMessages({ messages, abortSignal, chatId }: Parameters<ChatTransport<UIMessage>["sendMessages"]>[0]) {
		const { cwd, ...run } = this.config();
		if (!cwd) throw new Error("Choose a working folder before sending a message.");
		const prompt = lastUserText(messages);
		const runId = crypto.randomUUID();

		let stop = () => {};
		return new ReadableStream<UIMessageChunk>({
			start: (controller) => {
				const mapper = new ChunkMapper();
				let closed = false;
				const finish = () => {
					if (closed) return;
					closed = true;
					stop();
					try {
						controller.close();
					} catch {}
				};
				const dispatch = (event: ChatEvent) => {
					if (closed) return;
					for (const chunk of mapper.push(event)) controller.enqueue(chunk);
					if (event.type === "finish" || event.type === "error") finish();
				};

				const unsubscribe = onChatEvent(runId, dispatch);
				const onAbort = () => void api.cancelRun({ runId });
				abortSignal?.addEventListener("abort", onAbort, { once: true });
				stop = () => {
					unsubscribe();
					abortSignal?.removeEventListener("abort", onAbort);
				};

				api.startRun({ runId, chatId, cwd, prompt, ...run }).catch((error: unknown) =>
					dispatch({ type: "error", message: errorMessage(error) }),
				);
			},
			cancel: () => {
				stop();
				void api.cancelRun({ runId });
			},
		});
	}

	async reconnectToStream() {
		return null;
	}
}
