import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { which } from "../util/env";

/** How to start one MCP server over stdio. `name` is the key it is registered under. */
export interface McpLaunch {
	name: string;
	command: string;
	args: string[];
}

/**
 * Each apps/<project>/vulcanus-mcp.json declares:
 * { id, name, description, command, overrideEnv?, projectArgs?, startupContext? }.
 * command is an installed executable or a Python project script run via uv.
 * projectArgs, when present, precedes the selected working directory; startupContext
 * marks a server whose --startup-context output is injected on a new chat.
 */
export interface McpManifest {
	id: string;
	name: string;
	description: string;
	command: string;
	overrideEnv?: string;
	projectArgs?: string[];
	startupContext?: boolean;
}

export interface DiscoveredMcp {
	manifest: McpManifest;
	/** `null` when neither uv nor the installed command can start it. */
	launch: McpLaunch | null;
	reason?: string;
}

/**
 * Finds every MCP capability manifest, then works out how to launch each one for `cwd`.
 * First id wins: user manifests, then live project manifests, then packaged manifests.
 */
export async function discoverMcps(cwd?: string, appsDir?: string, userDir?: string): Promise<DiscoveredMcp[]> {
	const repo = appsDir ?? findUp(import.meta.dir, "apps") ?? findUp(process.cwd(), "apps");
	const sources = [
		...(userDir ? [{ root: userDir, flat: true }] : []),
		...(repo ? [{ root: repo, flat: false }] : []),
		// Packaged builds: electrobun.config.ts copies manifests next to the bundled `bun/`
		// folder, which is what `import.meta.dir` is at runtime (not this source folder).
		...(!appsDir ? [{ root: join(import.meta.dir, "../mcp-capabilities"), flat: true }] : []),
	];
	const found = new Map<string, { manifest: McpManifest; project: string }>();
	for (const { root, flat } of sources) {
		let entries: string[];
		try {
			entries = readdirSync(root).sort();
		} catch {
			continue;
		}
		for (const entry of entries) {
			const project = join(root, entry);
			const manifest = readManifest(flat ? project : join(project, "vulcanus-mcp.json"));
			if (manifest && !found.has(manifest.id)) found.set(manifest.id, { manifest, project });
		}
	}
	return Promise.all([...found.values()].map(({ manifest, project }) => resolveLaunch(manifest, project, cwd)));
}

/** Prefers `uv run` when the project has a pyproject.toml, else the command on PATH. */
async function resolveLaunch(manifest: McpManifest, project: string, cwd?: string): Promise<DiscoveredMcp> {
	const override = manifest.overrideEnv ? process.env[manifest.overrideEnv] : undefined;
	const pyproject = join(override || project, "pyproject.toml");
	const uv = existsSync(pyproject) ? await which("uv") : null;
	const command = uv ?? (await which(manifest.command));
	if (!command) {
		const hint = manifest.overrideEnv ? ` (${manifest.overrideEnv})` : "";
		return { manifest, launch: null, reason: `Install \`${manifest.command}\` on PATH or use uv with its project${hint}.` };
	}
	const args = uv ? ["run", "--project", dirname(pyproject), manifest.command] : [];
	if (cwd !== undefined && manifest.projectArgs) args.push(...manifest.projectArgs, cwd);
	return { manifest, launch: { name: manifest.id, command, args } };
}

/** Non-project directories and invalid manifests are not capabilities: they read as `null`. */
function readManifest(path: string): McpManifest | null {
	let value: Record<string, unknown>;
	try {
		value = JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return null;
	}
	const optional = (key: string, type: string) => value[key] === undefined || typeof value[key] === type;
	const valid =
		value !== null &&
		typeof value === "object" &&
		typeof value.id === "string" &&
		/^[a-zA-Z0-9_-]+$/.test(value.id) &&
		typeof value.name === "string" &&
		value.name !== "" &&
		typeof value.description === "string" &&
		typeof value.command === "string" &&
		value.command !== "" &&
		optional("overrideEnv", "string") &&
		optional("startupContext", "boolean") &&
		(value.projectArgs === undefined || (Array.isArray(value.projectArgs) && value.projectArgs.every((arg) => typeof arg === "string")));
	return valid ? (value as unknown as McpManifest) : null;
}

/** Walks up from `start` looking for `relative` (e.g. "apps"). */
function findUp(start: string, relative: string): string | null {
	let dir = start;
	for (let i = 0; i < 12; i++) {
		const candidate = join(dir, relative);
		if (existsSync(candidate)) return candidate;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return null;
}
