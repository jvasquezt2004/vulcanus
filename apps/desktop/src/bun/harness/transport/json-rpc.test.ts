import { afterEach, expect, test } from "bun:test";
import { JsonRpcProcess, type Notification } from "./json-rpc";

/** A tiny line-delimited JSON-RPC server, standing in for `codex app-server`. */
const SERVER = `
const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let buf = "";
for await (const chunk of process.stdin) {
	buf += chunk;
	let i;
	while ((i = buf.indexOf("\\n")) >= 0) {
		const msg = JSON.parse(buf.slice(0, i));
		buf = buf.slice(i + 1);
		if (msg.method === "echo") out({ id: msg.id, result: msg.params });
		else if (msg.method === "fail") out({ id: msg.id, error: { code: 1, message: "nope" } });
		else if (msg.method === "ping") { out({ method: "pong", params: { n: 1 } }); out({ id: msg.id, result: {} }); }
		else if (msg.method === "ask") out({ id: "srv-1", method: "approve", params: { what: "rm" } });
		else if (msg.method === "die") { console.error("fatal: gone"); process.exit(2); }
		else if (msg.id === "srv-1") out({ method: "answered", params: msg });
	}
}`;

let server: JsonRpcProcess | undefined;
const start = async () => (server = await JsonRpcProcess.spawn([process.execPath, "-e", SERVER]));
afterEach(() => server?.kill());

test("correlates responses and errors with their requests", async () => {
	const rpc = await start();
	expect(await rpc.request("echo", { a: 1 })).toEqual({ a: 1 });
	await expect(rpc.request("fail")).rejects.toThrow("nope");
});

test("delivers notifications to subscribers", async () => {
	const rpc = await start();
	const notes: Notification[] = [];
	const unsubscribe = rpc.subscribe((note) => notes.push(note));
	await rpc.request("ping");
	unsubscribe();
	await rpc.request("ping");
	expect(notes).toEqual([{ method: "pong", params: { n: 1 } }]);
});

test("refuses server requests unless a handler answers them", async () => {
	const rpc = await start();
	const answered = () =>
		new Promise<Record<string, unknown>>((resolve) => {
			const off = rpc.subscribe((note) => note.method === "answered" && (off(), resolve(note.params)));
		});

	let reply = answered();
	rpc.notify("ask");
	expect((await reply).error).toMatchObject({ code: -32601 });

	rpc.onRequest = (method, params) => ({ approved: method === "approve" && params.what === "rm" });
	reply = answered();
	rpc.notify("ask");
	expect((await reply).result).toEqual({ approved: true });
});

test("rejects pending and later requests once the process stops", async () => {
	const rpc = await start();
	await expect(rpc.request("die")).rejects.toThrow("fatal: gone");
	expect((await rpc.closed).message).toBe("fatal: gone");
	expect(rpc.isClosed).toBe(true);
	await expect(rpc.request("echo")).rejects.toThrow("fatal: gone");
});
