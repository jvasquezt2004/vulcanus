import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { findUp, which } from "./process";

export interface McpLaunch {
	name: string;
	command: string;
	args: string[];
}

let cached: Promise<McpLaunch | null> | undefined;

/**
 * How to launch the Vulcanus MCP server over stdio. The same server is handed to every
 * harness for the run only (per-run config), so nothing is written to the user's own
 * Claude / Codex / OpenCode configuration.
 *
 * Looked up in this order:
 *  1. `VULCANUS_MCP_DIR`: a checkout of `apps/mcp`, run through `uv run --project`.
 *  2. The monorepo layout: this app lives in `apps/desktop` next to `apps/mcp`.
 *  3. A `vulcanus` command on PATH, which is what `uv tool install` gives you. This is how an
 *     app installed outside the repository finds the server.
 */
export function vulcanusMcp(): Promise<McpLaunch | null> {
	cached ??= (async () => {
		const uv = await which("uv");
		const override = process.env.VULCANUS_MCP_DIR;
		const pyproject = override
			? `${override}/pyproject.toml`
			: (findUp(import.meta.dir, "apps/mcp/pyproject.toml") ?? findUp(process.cwd(), "apps/mcp/pyproject.toml"));
		if (uv && pyproject && existsSync(pyproject)) {
			return { name: "vulcanus", command: uv, args: ["run", "--project", dirname(pyproject), "vulcanus"] };
		}
		const installed = await which("vulcanus");
		return installed ? { name: "vulcanus", command: installed, args: [] } : null;
	})();
	return cached;
}
