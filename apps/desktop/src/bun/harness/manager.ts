import { statSync } from "node:fs";
import { HARNESS_IDS, type ChatEvent, type HarnessId, type HarnessInfo, type ModelCatalog, type ModelInfo, type RunRequest } from "../../shared/harness";
import { ClaudeAdapter } from "./claude";
import { CodexAdapter } from "./codex";
import { vulcanusMcp } from "./mcp";
import { OpenCodeAdapter } from "./opencode";
import { errorMessage } from "./process";
import type { HarnessAdapter } from "./types";

/** How long a harness' model list is trusted before the next request re-asks it. */
const MODEL_TTL_MS = 5 * 60_000;

interface ChatSession {
	harness: HarnessId;
	cwd: string;
	sessionId?: string;
}

/**
 * Owns the three harness adapters: model discovery (always asked of the harness itself),
 * per-chat session continuity, and run lifecycle. The Vulcanus MCP is attached to every run.
 */
export class HarnessManager {
	private adapters: Record<HarnessId, HarnessAdapter> = {
		claude: new ClaudeAdapter(),
		codex: new CodexAdapter(),
		opencode: new OpenCodeAdapter(),
	};
	private sessions = new Map<string, ChatSession>();
	private runs = new Map<string, AbortController>();
	private models = new Map<HarnessId, { at: number; promise: Promise<ModelInfo[]> }>();

	async mcpStatus(): Promise<{ available: boolean; reason?: string }> {
		return (await vulcanusMcp())
			? { available: true }
			: { available: false, reason: "Needs `uv` on PATH and the apps/mcp project (or VULCANUS_MCP_DIR)." };
	}

	listHarnesses(): Promise<HarnessInfo[]> {
		return Promise.all(
			HARNESS_IDS.map((id) =>
				this.adapters[id].detect().catch(
					(error): HarnessInfo => ({ id, name: this.adapters[id].name, installed: false, error: errorMessage(error) }),
				),
			),
		);
	}

	async listModels(harness: HarnessId, refresh = false): Promise<ModelCatalog> {
		const cached = this.models.get(harness);
		if (!refresh && cached && Date.now() - cached.at < MODEL_TTL_MS) {
			return { harness, models: await cached.promise };
		}
		const promise = this.adapters[harness].listModels();
		const entry = { at: Date.now(), promise };
		this.models.set(harness, entry);
		// A failed probe must not poison the cache.
		promise.catch(() => {
			if (this.models.get(harness) === entry) this.models.delete(harness);
		});
		return { harness, models: await promise };
	}

	/** Starts a turn and returns immediately; events stream through `send`. */
	startRun(req: RunRequest, send: (runId: string, event: ChatEvent) => void): void {
		void this.execute(req, send);
	}

	cancelRun(runId: string) {
		this.runs.get(runId)?.abort();
	}

	resetChat(chatId: string) {
		this.sessions.delete(chatId);
	}

	dispose() {
		for (const controller of this.runs.values()) controller.abort();
		for (const adapter of Object.values(this.adapters)) adapter.dispose?.();
	}

	private async execute(req: RunRequest, send: (runId: string, event: ChatEvent) => void) {
		const controller = new AbortController();
		this.runs.set(req.runId, controller);
		let terminal = false;
		const emit = (event: ChatEvent) => {
			if (terminal) return;
			if (event.type === "finish" || event.type === "error") terminal = true;
			if (event.type === "session") {
				const session = this.sessions.get(req.chatId);
				if (session) session.sessionId = event.sessionId;
			}
			send(req.runId, event);
		};

		try {
			if (!isDirectory(req.cwd)) throw new Error(`Working folder not found: ${req.cwd}`);

			// A chat belongs to one harness and one folder; changing either starts a fresh session.
			let session = this.sessions.get(req.chatId);
			if (!session || session.harness !== req.harness || session.cwd !== req.cwd) {
				session = { harness: req.harness, cwd: req.cwd };
				this.sessions.set(req.chatId, session);
			}

			await this.adapters[req.harness].run({
				req,
				sessionId: session.sessionId,
				mcp: await vulcanusMcp(),
				signal: controller.signal,
				emit,
			});
		} catch (error) {
			emit({ type: "error", message: errorMessage(error) });
		} finally {
			emit({ type: "finish" });
			this.runs.delete(req.runId);
		}
	}
}

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}
