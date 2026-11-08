import type { Database } from "bun:sqlite";
import type { ChatMessage, ChatSummary, SavedChat } from "../../shared/chats";
import type { HarnessId, RunRequest } from "../../shared/harness";

/** What the manager needs to continue a chat's harness session. */
export interface ChatSession {
	sessionId?: string;
	mcpFingerprint?: string;
}

export type TurnOutcome = "finished" | "error" | "cancelled";

const TITLE_LENGTH = 80;

interface ChatRow {
	id: string;
	title: string;
	harness: string;
	cwd: string;
	model: string | null;
	effort: string | null;
	session_id: string | null;
	mcp_fingerprint: string | null;
	created_at: number;
	updated_at: number;
}

const SUMMARY_COLUMNS = "id, title, harness, cwd, model, effort, created_at, updated_at";

/**
 * Saved chats: their harness sessions (written by the manager as turns run) and their
 * transcripts (written by the webview when a turn ends).
 */
export class ChatStore {
	constructor(
		private readonly db: Database,
		private readonly now: () => number = Date.now,
	) {}

	/**
	 * Records the start of a turn and returns the session to continue. The first turn
	 * creates the chat. A chat belongs to one harness and one folder, so a turn on another
	 * one moves the chat there and drops the old harness session.
	 */
	beginTurn(req: RunRequest): ChatSession {
		return this.db.transaction(() => {
			const at = this.now();
			const existing = this.row(req.chatId);
			if (!existing) {
				this.db
					.query(`INSERT INTO chats (id, title, harness, cwd, model, effort, created_at, updated_at)
						VALUES ($id, $title, $harness, $cwd, $model, $effort, $at, $at)`)
					.run({ id: req.chatId, title: titleOf(req.prompt), harness: req.harness, cwd: req.cwd, model: req.model ?? null, effort: req.effort ?? null, at });
			} else {
				const moved = existing.harness !== req.harness || existing.cwd !== req.cwd;
				this.db
					.query(`UPDATE chats SET harness = $harness, cwd = $cwd, model = $model, effort = $effort, updated_at = $at,
						session_id = CASE WHEN $moved THEN NULL ELSE session_id END,
						mcp_fingerprint = CASE WHEN $moved THEN NULL ELSE mcp_fingerprint END
						WHERE id = $id`)
					.run({ id: req.chatId, harness: req.harness, cwd: req.cwd, model: req.model ?? null, effort: req.effort ?? null, at, moved: moved ? 1 : 0 });
			}
			this.db
				.query(`INSERT INTO turns (id, chat_id, harness, model, effort, started_at) VALUES ($id, $chat, $harness, $model, $effort, $at)`)
				.run({ id: req.runId, chat: req.chatId, harness: req.harness, model: req.model ?? null, effort: req.effort ?? null, at });

			const row = this.row(req.chatId)!;
			return { sessionId: row.session_id ?? undefined, mcpFingerprint: row.mcp_fingerprint ?? undefined };
		})();
	}

	/** Updates the harness session; `sessionId: null` forgets it so the next turn starts afresh. */
	updateSession(chatId: string, patch: { sessionId?: string | null; mcpFingerprint?: string }) {
		if (patch.sessionId !== undefined) {
			this.db.query("UPDATE chats SET session_id = $value WHERE id = $id").run({ id: chatId, value: patch.sessionId });
		}
		if (patch.mcpFingerprint !== undefined) {
			this.db.query("UPDATE chats SET mcp_fingerprint = $value WHERE id = $id").run({ id: chatId, value: patch.mcpFingerprint });
		}
	}

	endTurn(runId: string, outcome: TurnOutcome, error?: string) {
		this.db
			.query("UPDATE turns SET finished_at = $at, outcome = $outcome, error = $error WHERE id = $id AND outcome IS NULL")
			.run({ id: runId, at: this.now(), outcome, error: error ?? null });
	}

	/** Most recently active first. */
	list(): ChatSummary[] {
		return this.db.query<ChatRow, []>(`SELECT ${SUMMARY_COLUMNS} FROM chats ORDER BY updated_at DESC`).all().map(toSummary);
	}

	load(chatId: string): SavedChat | null {
		const row = this.row(chatId);
		if (!row) return null;
		const messages = this.db
			.query<{ data: string }, { id: string }>("SELECT data FROM messages WHERE chat_id = $id ORDER BY position")
			.all({ id: chatId })
			.map(({ data }) => JSON.parse(data) as ChatMessage);
		return { chat: toSummary(row), messages };
	}

	/**
	 * Replaces the chat's transcript. Returns false when the chat does not exist (its first
	 * turn failed before it was recorded), in which case nothing is saved.
	 */
	saveMessages(chatId: string, messages: ChatMessage[]): boolean {
		return this.db.transaction(() => {
			if (!this.row(chatId)) return false;
			this.db.query("DELETE FROM messages WHERE chat_id = $id").run({ id: chatId });
			const insert = this.db.query("INSERT INTO messages (chat_id, id, position, role, data) VALUES ($chat, $id, $position, $role, $data)");
			messages.forEach((message, position) => insert.run({ chat: chatId, id: message.id, position, role: message.role, data: JSON.stringify(message) }));
			return true;
		})();
	}

	/** Forgets the chat, its turns and its transcript. The harness' own session files are left alone. */
	delete(chatId: string) {
		this.db.query("DELETE FROM chats WHERE id = $id").run({ id: chatId });
	}

	private row(chatId: string): ChatRow | null {
		return this.db.query<ChatRow, { id: string }>("SELECT * FROM chats WHERE id = $id").get({ id: chatId });
	}
}

function toSummary(row: Pick<ChatRow, "id" | "title" | "harness" | "cwd" | "model" | "effort" | "created_at" | "updated_at">): ChatSummary {
	return {
		id: row.id,
		title: row.title,
		harness: row.harness as HarnessId,
		cwd: row.cwd,
		...(row.model ? { model: row.model } : {}),
		...(row.effort ? { effort: row.effort } : {}),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function titleOf(prompt: string): string {
	const line = prompt.trim().split("\n")[0]!.trim();
	if (!line) return "Untitled chat";
	return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : line;
}
