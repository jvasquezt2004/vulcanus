import type { McpLaunch } from "./discover";

/** The MCP servers a run should have on, and the known ones it should keep off. */
export interface McpSelection {
	enabled: McpLaunch[];
	/**
	 * Discovered servers that are disabled or unavailable. Codex and OpenCode merge our
	 * servers into the user's own config, so these are listed with `enabled: false` to stop
	 * a same-named server from the user's config being used instead.
	 */
	disabled: McpLaunch[];
}

/** One config entry per server, keyed by name. Enabled entries win a name clash. */
function byName<T>({ enabled, disabled }: McpSelection, entry: (launch: McpLaunch, enabled: boolean) => T): Record<string, T> {
	return Object.fromEntries([
		...disabled.map((launch) => [launch.name, entry(launch, false)] as const),
		...enabled.map((launch) => [launch.name, entry(launch, true)] as const),
	]);
}

/**
 * Claude Code's `--mcp-config` JSON. Only enabled servers are listed: it runs with
 * `--strict-mcp-config`, which ignores the user's own MCP config entirely.
 */
export function claudeMcpConfig({ enabled }: McpSelection) {
	return { mcpServers: byName({ enabled, disabled: [] }, ({ command, args }) => ({ type: "stdio", command, args })) };
}

/** Codex's `config` override for `thread/start` and `thread/resume`. */
export function codexMcpConfig(selection: McpSelection) {
	return { mcp_servers: byName(selection, ({ command, args }, enabled) => ({ command, args, enabled })) };
}

/** OpenCode's `OPENCODE_CONFIG_CONTENT`. */
export function openCodeMcpConfig(selection: McpSelection) {
	return { mcp: byName(selection, ({ command, args }, enabled) => ({ type: "local", command: [command, ...args], enabled })) };
}
