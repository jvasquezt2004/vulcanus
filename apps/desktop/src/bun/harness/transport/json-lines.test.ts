import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import type { ChatEvent } from "../../../shared/harness";
import { runJsonLines } from "./json-lines";

/** Runs a Bun script as a stand-in CLI and collects what reaches the caller. */
async function collect(script: string, opts: { stdin?: string; signal?: AbortSignal } = {}): Promise<ChatEvent[]> {
	const events: ChatEvent[] = [];
	await runJsonLines({
		cmd: [process.execPath, "-e", script],
		cwd: tmpdir(),
		stdin: opts.stdin,
		signal: opts.signal ?? new AbortController().signal,
		map: (raw) => [{ type: "text-delta", id: "x", delta: JSON.stringify(raw) }],
		emit: (event) => events.push(event),
	});
	return events;
}

test("maps each JSON line, skips other output and finishes on a clean exit", async () => {
	const events = await collect(`console.log('{"a":1}'); console.log('noise'); console.log('{"b":2}')`);
	expect(events).toEqual([
		{ type: "text-delta", id: "x", delta: '{"a":1}' },
		{ type: "text-delta", id: "x", delta: '{"b":2}' },
		{ type: "finish" },
	]);
});

test("passes stdin through", async () => {
	const events = await collect(`const t = await Bun.stdin.text(); console.log(JSON.stringify({ got: t }))`, { stdin: "hello" });
	expect(events[0]).toEqual({ type: "text-delta", id: "x", delta: '{"got":"hello"}' });
});

test("turns a failed exit into an error carrying the end of stderr", async () => {
	const events = await collect(`console.error("first\\nreal cause"); process.exit(3)`);
	expect(events).toEqual([{ type: "error", message: "first\nreal cause" }]);
});

test("cancellation kills the process and finishes quietly", async () => {
	const controller = new AbortController();
	const pending = collect(`console.log('{"started":true}'); setInterval(() => {}, 1000)`, { signal: controller.signal });
	setTimeout(() => controller.abort(), 200);
	expect((await pending).at(-1)).toEqual({ type: "finish" });
});
