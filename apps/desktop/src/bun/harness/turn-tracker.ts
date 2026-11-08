import type { ChatEvent } from "../../shared/harness";

/**
 * Bookkeeping every event translator needs within one turn. Harnesses report the same
 * thing more than once: a tool call when it starts and again when it ends, text first as
 * deltas and then as a complete message, or a part re-sent as it grows.
 */
export class TurnTracker {
	private calls = new Set<string>();
	private streamed = new Set<string>();
	private texts = new Map<string, string>();

	/** The tool-call event the first time `id` is seen; nothing on later reports. */
	toolCall(id: string, name: string, input: unknown): ChatEvent[] {
		if (this.calls.has(id)) return [];
		this.calls.add(id);
		return [{ type: "tool-call", id, name, input }];
	}

	/** Records that content `id` arrived as deltas, so its complete copy is skipped. */
	markStreamed(id: string) {
		this.streamed.add(id);
	}

	wasStreamed(id: string): boolean {
		return this.streamed.has(id);
	}

	/** For a part re-sent in full as it grows: only the text not forwarded yet. */
	growth(id: string, text: string): string {
		const previous = this.texts.get(id) ?? "";
		this.texts.set(id, text);
		return text.startsWith(previous) ? text.slice(previous.length) : text;
	}
}
