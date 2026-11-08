import { harnessEnv } from "../util/env";
import type { McpLaunch } from "./discover";

const LIMIT_BYTES = 64 * 1024;
const TIMEOUT_MS = 5_000;

/**
 * Runs `<server> --startup-context` and returns what it prints. Reads only a bounded
 * snapshot, and never puts process output into errors or logs.
 */
export async function memoryStartupContext(launch: McpLaunch, cwd: string, signal: AbortSignal): Promise<string> {
	if (signal.aborted) throw new Error("Cancelled");
	const env = await harnessEnv();
	if (signal.aborted) throw new Error("Cancelled");
	const proc = Bun.spawn([launch.command, ...launch.args, "--startup-context"], {
		cwd,
		env,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "ignore",
	});
	const reader = proc.stdout.getReader();
	const { promise: interrupted, reject } = Promise.withResolvers<never>();
	const onAbort = () => reject(new Error("Cancelled"));
	signal.addEventListener("abort", onAbort, { once: true });
	if (signal.aborted) onAbort();
	const timer = setTimeout(() => reject(new Error("Timed out")), TIMEOUT_MS);

	const collect = async () => {
		const decoder = new TextDecoder();
		let size = 0;
		let text = "";
		for (;;) {
			const part = await reader.read();
			if (part.done) break;
			size += part.value.byteLength;
			if (size > LIMIT_BYTES) throw new Error("Context too large");
			text += decoder.decode(part.value, { stream: true });
		}
		text += decoder.decode();
		if ((await proc.exited) !== 0) throw new Error("Startup failed");
		return text;
	};

	try {
		return await Promise.race([collect(), interrupted]);
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", onAbort);
		proc.kill();
		void reader.cancel().catch(() => {});
	}
}
