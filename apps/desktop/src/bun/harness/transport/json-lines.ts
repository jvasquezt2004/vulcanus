import type { ChatEvent } from "../../shared/harness";
import { errorMessage, harnessEnv, jsonLines, tail } from "./process";

export interface JsonCliRun {
	cmd: string[];
	cwd: string;
	env?: Record<string, string>;
	/** Written to stdin, which is then closed. Omit for no stdin. */
	stdin?: string;
	signal: AbortSignal;
	/** Maps one parsed stdout JSON line to zero or more normalized events. */
	map: (raw: unknown) => ChatEvent[];
	emit: (event: ChatEvent) => void;
}

/**
 * Runs a CLI that prints one JSON event per line and exits when the turn is over
 * (Claude Code `-p`, `opencode run --format json`). Guarantees a terminal event.
 */
export async function runJsonCli(run: JsonCliRun): Promise<void> {
	let terminal = false;
	const emit = (event: ChatEvent) => {
		if (terminal) return;
		if (event.type === "finish" || event.type === "error") terminal = true;
		run.emit(event);
	};

	let proc: ReturnType<typeof Bun.spawn> | undefined;
	try {
		proc = Bun.spawn(run.cmd, {
			cwd: run.cwd,
			env: await harnessEnv(run.env),
			stdin: run.stdin === undefined ? "ignore" : new Blob([run.stdin]),
			stdout: "pipe",
			stderr: "pipe",
		});
		const kill = () => proc?.kill();
		run.signal.addEventListener("abort", kill, { once: true });

		const stderr = new Response(proc.stderr as ReadableStream).text();
		for await (const raw of jsonLines(proc.stdout as ReadableStream<Uint8Array>)) {
			for (const event of run.map(raw)) emit(event);
		}
		const exitCode = await proc.exited;
		run.signal.removeEventListener("abort", kill);

		if (run.signal.aborted) return emit({ type: "finish" });
		if (exitCode !== 0) {
			const detail = tail(await stderr);
			return emit({ type: "error", message: detail || `${run.cmd[0]} exited with code ${exitCode}` });
		}
		emit({ type: "finish" });
	} catch (error) {
		proc?.kill();
		emit({ type: "error", message: errorMessage(error) });
	}
}
