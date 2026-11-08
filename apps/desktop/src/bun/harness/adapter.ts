import type { ChatEvent, EffortOption, HarnessId, HarnessInfo, ModelInfo, RunRequest } from "../../shared/harness";
import type { McpSelection } from "./mcp/config";
import { runJsonLines } from "./transport/json-lines";
import { which } from "./util/env";
import { capture } from "./util/process";

export interface RunContext {
	req: RunRequest;
	/** Harness session to continue; undefined on the first turn of a chat. */
	sessionId?: string;
	mcp: McpSelection;
	signal: AbortSignal;
	emit: (event: ChatEvent) => void;
}

/**
 * One external coding agent. The manager owns sessions, MCP selection and the run
 * lifecycle; an adapter only speaks its harness' protocol.
 */
export interface HarnessAdapter {
	readonly id: HarnessId;
	readonly name: string;
	/**
	 * The harness reads MCP configuration only when a session starts, so a change of
	 * servers needs a new session rather than continuing the old one.
	 */
	readonly restartOnMcpChange?: boolean;
	/** Cheap check: is the CLI present and what version. */
	detect(): Promise<HarnessInfo>;
	/** Asks the harness itself for the models it currently offers. */
	listModels(): Promise<ModelInfo[]>;
	/**
	 * Runs one turn, emitting normalized events. May throw; the manager turns that into an
	 * `error` event and guarantees the turn ends with exactly one `finish` or `error`.
	 */
	run(ctx: RunContext): Promise<void>;
	dispose?(): void;
}

/** A harness driven through a CLI found on the login-shell PATH. */
export abstract class CliHarness implements HarnessAdapter {
	abstract readonly id: HarnessId;
	abstract readonly name: string;
	/** Executable name, looked up on PATH. */
	protected abstract readonly bin: string;

	abstract listModels(): Promise<ModelInfo[]>;
	abstract run(ctx: RunContext): Promise<void>;

	/**
	 * Pulls the version out of `<bin> --version`: the first dotted number, so it handles
	 * `2.1.0 (Claude Code)`, `codex-cli 0.150.0` and a bare `1.2.3` alike.
	 */
	protected parseVersion(stdout: string): string | undefined {
		return stdout.match(/\d+\.\d+\S*/)?.[0] ?? (stdout.trim().split("\n")[0] || undefined);
	}

	async detect(): Promise<HarnessInfo> {
		const path = await which(this.bin);
		if (!path) return { id: this.id, name: this.name, installed: false, error: this.notFound() };
		const { stdout } = await capture([path, "--version"], { timeoutMs: 10_000 }).catch(() => ({ stdout: "" }));
		return { id: this.id, name: this.name, installed: true, version: this.parseVersion(stdout) };
	}

	/** Absolute path of the CLI, or throws the "not installed" error. */
	protected async requireBin(): Promise<string> {
		const path = await which(this.bin);
		if (!path) throw new Error(this.notFound());
		return path;
	}

	private notFound() {
		return `\`${this.bin}\` was not found on PATH`;
	}
}

/** What to run for one turn of a `JsonLinesHarness`. */
export interface Invocation {
	args: string[];
	env?: Record<string, string>;
	stdin?: string;
}

/**
 * A harness that runs one process per turn, which prints one JSON event per line and exits
 * when the turn is over. Subclasses only say what to run and how to read its events.
 */
export abstract class JsonLinesHarness extends CliHarness {
	protected abstract invocation(ctx: RunContext): Invocation | Promise<Invocation>;
	/** A fresh, per-turn translator from the CLI's events to `ChatEvent`s. */
	protected abstract createMapper(): { map(raw: unknown): ChatEvent[] };

	async run(ctx: RunContext): Promise<void> {
		const bin = await this.requireBin();
		const { args, env, stdin } = await this.invocation(ctx);
		const mapper = this.createMapper();
		await runJsonLines({
			cmd: [bin, ...args],
			cwd: ctx.req.cwd,
			env,
			stdin,
			signal: ctx.signal,
			map: (raw) => mapper.map(raw),
			emit: ctx.emit,
		});
	}
}

const EFFORT_LABELS: Record<string, string> = {
	none: "None",
	minimal: "Minimal",
	low: "Low",
	medium: "Medium",
	high: "High",
	xhigh: "Extra high",
	max: "Max",
	ultra: "Ultra",
};

export function effortOption(id: string, description?: string): EffortOption {
	const label = EFFORT_LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
	return description ? { id, label, description } : { id, label };
}
