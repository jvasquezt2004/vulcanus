/**
 * Types shared by the Rust host and the webview.
 *
 * A "harness" is an external coding agent (Claude Code, Codex, OpenCode) that the app
 * drives on top of. Each Rust harness adapter translates that agent's
 * own protocol into the normalized `ChatEvent` stream defined here.
 */

export const HARNESS_IDS = ["claude", "codex", "opencode"] as const;
export type HarnessId = (typeof HARNESS_IDS)[number];

export interface HarnessInfo {
	id: HarnessId;
	name: string;
	/** The CLI was found on this machine. */
	installed: boolean;
	version?: string;
	/** Why the harness is unusable (not installed, probe failed...). */
	error?: string;
}

export interface EffortOption {
	/** Value passed back to the harness (`low`, `high`, an OpenCode variant name...). */
	id: string;
	label: string;
	description?: string;
}

/** A model as reported live by the harness itself. Never hardcoded. */
export interface ModelInfo {
	/** Value passed back to the harness to select the model. */
	id: string;
	label: string;
	description?: string;
	/** Optional heading to group the model under (e.g. the OpenCode provider). */
	group?: string;
	/** Empty when the model has no selectable reasoning effort. */
	efforts: EffortOption[];
	defaultEffort?: string;
	isDefault?: boolean;
}

export interface ModelCatalog {
	harness: HarnessId;
	models: ModelInfo[];
}

/** Normalized stream emitted by every adapter; the webview turns it into AI SDK UI chunks. */
export type ChatEvent =
	/** The harness' own session id, used to continue the conversation on the next turn. */
	| { type: "session"; sessionId: string }
	| { type: "text-delta"; id: string; delta: string }
	| { type: "reasoning-delta"; id: string; delta: string }
	| { type: "tool-call"; id: string; name: string; input: unknown }
	| { type: "tool-result"; id: string; output: unknown; isError?: boolean }
	/** Non-fatal status surfaced to the user without ending the turn. */
	| { type: "warning"; message: string }
	| { type: "finish" }
	| { type: "error"; message: string };

export interface RunRequest {
	/** Unique per submitted turn; correlates streamed events and cancellation. */
	runId: string;
	/** Stable per conversation; lets the main process continue the harness' session. */
	chatId: string;
	harness: HarnessId;
	prompt: string;
	cwd: string;
	/** `undefined` lets the harness pick its own default. */
	model?: string;
	effort?: string;
}

/** A value the user sets for a capability, passed to it as an environment variable. */
export interface CapabilitySetting {
	key: string;
	label: string;
	help?: string;
	/** Shown masked. */
	secret?: boolean;
}

export interface Capability {
	id: string;
	kind?: "mcp" | "cli";
	name: string;
	description: string;
	available: boolean;
	reason?: string;
	enabled: boolean;
	/** Values the capability reads from Settings (an API key, ...). */
	settings?: CapabilitySetting[];
}

export interface Skill extends Capability {
	/** Source folder, for diagnosing invalid or unavailable skills. */
	path: string;
}

export interface SkillCatalog {
	/** Discovery order; an earlier folder overrides a later skill with the same ID. */
	roots: string[];
	skills: Skill[];
}

export interface SkillDetail {
	skill: Skill;
	/** Original SKILL.md, including its metadata. */
	content: string;
	/** Bundled file paths relative to the skill folder. */
	files: string[];
}

export interface NewSkill {
	name: string;
	description: string;
	instructions: string;
}

export interface SandboxStatus {
	supported: boolean;
	ready: boolean;
	/** The host is provisioning the runtime (at launch or on request); poll until it clears. */
	preparing?: boolean;
	reason?: string;
	python?: { version: string; numpy: string; pandas: string };
	profileRoot?: string;
	loginCommands?: Partial<Record<HarnessId, string>>;
}

export interface AppSettings {
	harness: HarnessId;
	/** Working directory the harnesses operate in; null until a folder is picked. */
	cwd: string | null;
	/** Last chosen model and effort, remembered per harness. */
	selections: Partial<Record<HarnessId, { model?: string; effort?: string }>>;
	/** Missing entries are enabled by default. */
	capabilityEnabled: Record<string, boolean>;
	/** Per capability, the environment values set in Settings: {id: {ENV_KEY: value}}. */
	capabilityEnv: Record<string, Record<string, string>>;
	/** App-owned skills only; missing entries are enabled by default. */
	skillEnabled: Record<string, boolean>;
}

export const DEFAULT_SETTINGS: AppSettings = {
	harness: "claude",
	cwd: null,
	selections: {},
	capabilityEnabled: {},
	capabilityEnv: {},
	skillEnabled: {},
};
