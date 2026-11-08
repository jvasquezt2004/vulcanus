import type { ChatEvent, EffortOption, HarnessId, HarnessInfo, ModelInfo, RunRequest } from "../../shared/harness";
import type { McpLaunch } from "./mcp";

export interface RunContext {
	req: RunRequest;
	/** Harness session to continue; undefined on the first turn of a chat. */
	sessionId?: string;
	/** Available MCP servers to activate for this run. */
	mcp: McpLaunch[];
	/** Discovered servers not selected for this run, including unavailable ones. */
	disabledMcp: McpLaunch[];
	signal: AbortSignal;
	emit: (event: ChatEvent) => void;
}

export interface HarnessAdapter {
	readonly id: HarnessId;
	readonly name: string;
	/** Cheap check: is the CLI present and what version. */
	detect(): Promise<HarnessInfo>;
	/** Asks the harness itself for the models it currently offers. */
	listModels(): Promise<ModelInfo[]>;
	/** Runs one turn, emitting normalized events. Always ends with `finish` or `error`. */
	run(ctx: RunContext): Promise<void>;
	dispose?(): void;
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
