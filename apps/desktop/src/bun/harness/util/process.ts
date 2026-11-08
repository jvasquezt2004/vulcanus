import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

let loginPath: Promise<string> | undefined;

/**
 * PATH as a login + interactive shell sees it. A desktop app launched from a launcher
 * does not inherit the user's shell profile, so tools installed through mise, nvm, uv,
 * ~/.local/bin, etc. would otherwise be invisible to it.
 */
function resolveLoginPath(): Promise<string> {
	loginPath ??= (async () => {
		const fallback = process.env.PATH ?? "";
		const shell = process.env.SHELL || "/bin/sh";
		try {
			const proc = Bun.spawn([shell, "-ilc", 'printf "__VPATH__%s__VEND__" "$PATH"'], {
				stdout: "pipe",
				stderr: "ignore",
				stdin: "ignore",
			});
			const timer = setTimeout(() => proc.kill(), 5000);
			const out = await new Response(proc.stdout).text();
			clearTimeout(timer);
			const match = out.match(/__VPATH__(.*?)__VEND__/s);
			if (!match?.[1]) return fallback;
			// Keep anything the app was launched with, then add the shell's view.
			return [...new Set([...match[1].split(":"), ...fallback.split(":")])].filter(Boolean).join(":");
		} catch {
			return fallback;
		}
	})();
	return loginPath;
}

/** Environment for every spawned harness: the app's env with the login-shell PATH. */
export async function harnessEnv(extra: Record<string, string> = {}): Promise<Record<string, string>> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) env[key] = value;
	}
	env.PATH = await resolveLoginPath();
	return { ...env, ...extra };
}

/** Finds an executable on the login-shell PATH. */
export async function which(bin: string): Promise<string | null> {
	return Bun.which(bin, { PATH: await resolveLoginPath() });
}

export interface CaptureResult {
	stdout: string;
	stderr: string;
	exitCode: number;
}

/** Runs a short-lived command to completion, with a timeout. */
export async function capture(
	cmd: string[],
	opts: { cwd?: string; timeoutMs?: number; stdin?: string; env?: Record<string, string> } = {},
): Promise<CaptureResult> {
	const proc = Bun.spawn(cmd, {
		cwd: opts.cwd,
		env: await harnessEnv(opts.env),
		stdin: opts.stdin === undefined ? "ignore" : new Blob([opts.stdin]),
		stdout: "pipe",
		stderr: "pipe",
	});
	const timer = setTimeout(() => proc.kill(), opts.timeoutMs ?? 20_000);
	try {
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		return { stdout, stderr, exitCode };
	} finally {
		clearTimeout(timer);
	}
}

/** Async-iterates a byte stream with an explicit reader (DOM typings lack stream iteration). */
export async function* chunks(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
	const reader = stream.getReader();
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return;
			if (value) yield value;
		}
	} finally {
		reader.releaseLock();
	}
}

/** Yields one parsed JSON value per line, ignoring blank or non-JSON lines. */
export async function* jsonLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
	const decoder = new TextDecoder();
	let buffer = "";
	const parse = (line: string): unknown | undefined => {
		const trimmed = line.trim();
		if (!trimmed.startsWith("{")) return undefined;
		try {
			return JSON.parse(trimmed);
		} catch {
			return undefined;
		}
	};
	for await (const chunk of chunks(stream)) {
		buffer += decoder.decode(chunk, { stream: true });
		let newline: number;
		while ((newline = buffer.indexOf("\n")) >= 0) {
			const value = parse(buffer.slice(0, newline));
			buffer = buffer.slice(newline + 1);
			if (value !== undefined) yield value;
		}
	}
	const rest = parse(buffer);
	if (rest !== undefined) yield rest;
}

export function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

export function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Last non-empty lines of stderr, for error messages. */
export function tail(text: string, lines = 6): string {
	return text.trim().split("\n").slice(-lines).join("\n").trim();
}

/** Walks up from `start` looking for `relative` (e.g. "apps/mcp/pyproject.toml"). */
export function findUp(start: string, relative: string): string | null {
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
