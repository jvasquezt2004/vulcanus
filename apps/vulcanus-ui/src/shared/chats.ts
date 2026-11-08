import type { HarnessId } from "./harness";

/** A saved conversation, as listed in the chat history. */
export interface ChatSummary {
	id: string;
	/** The first line of the first prompt. */
	title: string;
	harness: HarnessId;
	cwd: string;
	/** The model and effort of the latest turn; `undefined` means the harness default. */
	model?: string;
	effort?: string;
	/** Epoch milliseconds. */
	createdAt: number;
	updatedAt: number;
}

/**
 * A message as the webview's chat shows it (an AI SDK `UIMessage`). The main process stores
 * it as-is and never looks inside `parts`.
 */
export interface ChatMessage {
	id: string;
	role: "system" | "user" | "assistant";
	parts: unknown[];
	metadata?: unknown;
}

export interface SavedChat {
	chat: ChatSummary;
	messages: ChatMessage[];
}
