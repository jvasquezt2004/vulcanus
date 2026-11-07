import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { findUp, harnessEnv, which } from "./process";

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
	launch: McpLaunch | null;
	reason?: string;
}

export async function discoverMcps(cwd?: string, appsDir?: string, userDir?: string): Promise<DiscoveredMcp[]> {
	const repo = appsDir ?? findUp(import.meta.dir, "apps") ?? findUp(process.cwd(), "apps");
	// First ID wins: user manifests, live project manifests, then packaged manifests.
	const sources = [
		...(userDir ? [{ root: userDir, flat: true }] : []),
		...(repo ? [{ root: repo, flat: false }] : []),
		...(!appsDir ? [{ root: join(import.meta.dir, "../mcp-capabilities"), flat: true }] : []),
	];
	const manifests: { manifest: McpManifest; project: string }[] = [];
	for (const { root, flat } of sources) {
		let entries: string[];
		try { entries = readdirSync(root).sort(); } catch { continue; }
		for (const entry of entries) {
			const project = join(root, entry);
			try {
				const value = JSON.parse(readFileSync(flat ? project : join(project, "vulcanus-mcp.json"), "utf8"));
				if (!value || typeof value.id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(value.id)
					|| typeof value.name !== "string" || !value.name || typeof value.description !== "string"
					|| typeof value.command !== "string" || !value.command
					|| (value.overrideEnv !== undefined && typeof value.overrideEnv !== "string")
					|| (value.projectArgs !== undefined && (!Array.isArray(value.projectArgs) || !value.projectArgs.every((arg: unknown) => typeof arg === "string")))
					|| (value.startupContext !== undefined && typeof value.startupContext !== "boolean")) continue;
				if (manifests.some(({ manifest }) => manifest.id === value.id)) continue;
				manifests.push({ manifest: value, project });
			} catch {
				// Non-project directories and invalid manifests are not capabilities.
			}
		}
	}
	return Promise.all(manifests.map(async ({ manifest, project }) => {
		const override = manifest.overrideEnv ? process.env[manifest.overrideEnv] : undefined;
		const pyproject = join(override || project, "pyproject.toml");
		const uv = existsSync(pyproject) ? await which("uv") : null;
		const installed = uv ? null : await which(manifest.command);
		const args = uv ? ["run", "--project", dirname(pyproject), manifest.command] : [];
		if (cwd !== undefined && manifest.projectArgs) args.push(...manifest.projectArgs, cwd);
		const command = uv ?? installed;
		return {
			manifest,
			launch: command ? { name: manifest.id, command, args } : null,
			...(!command ? { reason: `Install \`${manifest.command}\` on PATH or use uv with its project${manifest.overrideEnv ? ` (${manifest.overrideEnv})` : ""}.` } : {}),
		};
	}));
}

/** Read only a bounded startup snapshot; never expose process output in errors or logs. */
export async function memoryStartupContext(launch: McpLaunch, cwd: string, signal: AbortSignal): Promise<string> {
	if (signal.aborted) throw new Error("Cancelled");
	const env = await harnessEnv();
	if (signal.aborted) throw new Error("Cancelled");
	const proc = Bun.spawn([launch.command, ...launch.args, "--startup-context"], {
		cwd, env, stdin: "ignore", stdout: "pipe", stderr: "ignore",
	});
	const reader = proc.stdout.getReader();
	const limit = 64 * 1024;
	const { promise: interrupted, reject } = Promise.withResolvers<never>();
	const onAbort = () => reject(new Error("Cancelled"));
	signal.addEventListener("abort", onAbort, { once: true });
	if (signal.aborted) onAbort();
	const timer = setTimeout(() => reject(new Error("Timed out")), 5_000);
	try {
		const collect = async () => {
			const decoder = new TextDecoder();
			let size = 0;
			let text = "";
			for (;;) {
				const part = await reader.read();
				if (part.done) break;
				size += part.value.byteLength;
				if (size > limit) throw new Error("Context too large");
				text += decoder.decode(part.value, { stream: true });
			}
			text += decoder.decode();
			if (await proc.exited !== 0) throw new Error("Startup failed");
			return text;
		};
		return await Promise.race([collect(), interrupted]);
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", onAbort);
		proc.kill();
		void reader.cancel().catch(() => {});
	}
}
