import { basename } from "node:path";
import type { ChatEvent } from "../../../shared/harness";
import { harnessEnv } from "../util/env";
import { tryParse } from "../util/json";
import { chunks, tail } from "../util/process";

/** Yields one parsed JSON object per line, skipping blank and non-JSON lines. */
export async function* jsonLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
	const decoder = new TextDecoder();
	const parse = (line: string) => (line.trimStart().startsWith("{") ? tryParse(line) : undefined);
	let buffer = "";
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

export interface JsonLinesRun {
	cmd: string[];
	cwd: string;
	env?: Record<string, string>;
	/** Written to stdin, which is then closed. Omit for no stdin. */
	stdin?: string;
	signal: AbortSignal;
	/** Maps one parsed stdout line to zero or more normalized events. */
	map: (raw: unknown) => ChatEvent[];
	emit: (event: ChatEvent) => void;
}

/**
 * Runs a CLI that prints one JSON event per line and exits when the turn is over
 * (`claude -p`, `opencode run --format json`). Ends with `finish` on a clean exit or
 * cancellation, `error` on a failed exit. The caller keeps only the first terminal event,
 * so a mapper may report its own error before the process exits.
 */
export async function runJsonLines(run: JsonLinesRun): Promise<void> {
	const proc = Bun.spawn(run.cmd, {
		cwd: run.cwd,
		env: await harnessEnv(run.env),
		stdin: run.stdin === undefined ? "ignore" : new Blob([run.stdin]),
		stdout: "pipe",
		stderr: "pipe",
	});
	const kill = () => proc.kill();
	run.signal.addEventListener("abort", kill, { once: true });
	if (run.signal.aborted) kill();
	try {
		const stderr = new Response(proc.stderr).text();
		for await (const raw of jsonLines(proc.stdout)) {
			for (const event of run.map(raw)) run.emit(event);
		}
		const exitCode = await proc.exited;
		if (exitCode === 0 || run.signal.aborted) return run.emit({ type: "finish" });
		const detail = tail(await stderr);
		run.emit({ type: "error", message: detail || `${basename(run.cmd[0] ?? "process")} exited with code ${exitCode}` });
	} finally {
		run.signal.removeEventListener("abort", kill);
		proc.kill();
	}
}
