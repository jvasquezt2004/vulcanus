import { harnessEnv } from "./env";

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

/** Keeps the last `max` characters of a stream as it arrives, for error messages. */
export function stderrTail(stream: ReadableStream<Uint8Array>, max = 4000): () => string {
	let text = "";
	void (async () => {
		const decoder = new TextDecoder();
		for await (const chunk of chunks(stream)) text = (text + decoder.decode(chunk, { stream: true })).slice(-max);
	})().catch(() => {});
	return () => tail(text);
}

/** Last non-empty lines of some output, for error messages. */
export function tail(text: string, lines = 6): string {
	return text.trim().split("\n").slice(-lines).join("\n").trim();
}
