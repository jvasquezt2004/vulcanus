import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_IDS, type ChatEvent, type HarnessId, type RunRequest } from "../../shared/harness";
import { HarnessManager } from "./manager";
import { memoryStartupContext, type McpLaunch } from "./mcp";
import type { HarnessAdapter, RunContext } from "./types";

const launch: McpLaunch = { name: "memory", command: "memory-mcp", args: [] };

function fixture(startup: (launch: McpLaunch, cwd: string, signal: AbortSignal) => Promise<string> = async () => "remembered preference", enabled: Record<string, boolean> = {}) {
	const runs: RunContext[] = [];
	const projects: (string | undefined)[] = [];
	const adapter = (id: HarnessId): HarnessAdapter => ({
		id, name: id,
		detect: async () => ({ id, name: id, installed: true }),
		listModels: async () => [],
		run: async (ctx: RunContext) => {
			runs.push(ctx);
			ctx.emit({ type: "session", sessionId: `${id}-session` });
			ctx.emit({ type: "finish" });
		},
	});
	const adapters: Record<HarnessId, HarnessAdapter> = {
		claude: adapter("claude"), codex: adapter("codex"), opencode: adapter("opencode"),
	};
	const manager = new HarnessManager({
		adapters,
		discover: async (cwd) => {
			projects.push(cwd);
			return [{
				manifest: { id: "memory", name: "Memory", description: "Memory", command: "memory-mcp", startupContext: true },
				launch: { ...launch, args: ["--project", cwd ?? ""] },
			}];
		},
		capabilityEnabled: async () => enabled,
		startupContext: startup,
	});
	return { manager, runs, projects };
}

function run(manager: HarnessManager, req: RunRequest): Promise<ChatEvent[]> {
	const { promise, resolve } = Promise.withResolvers<ChatEvent[]>();
	const events: ChatEvent[] = [];
	manager.startRun(req, (_id, event) => {
		events.push(event);
		if (event.type === "finish" || event.type === "error") resolve(events);
	});
	return promise;
}

function request(harness: HarnessId, cwd: string, chatId = harness): RunRequest {
	return { runId: crypto.randomUUID(), chatId, harness, cwd, prompt: "Original user request" };
}

describe("memory startup lifecycle", () => {
	test("injects once per session and configures every harness and turn for its project", async () => {
		const first = mkdtempSync(join(tmpdir(), "vulcanus-memory-a-"));
		const second = mkdtempSync(join(tmpdir(), "vulcanus-memory-b-"));
		const { manager, runs, projects } = fixture();
		for (const harness of HARNESS_IDS) {
			await run(manager, request(harness, first));
			await run(manager, request(harness, first));
			await run(manager, request(harness, second));
		}
		for (let index = 0; index < runs.length; index += 3) {
			const [initial, resumed, changed] = runs.slice(index, index + 3);
			expect(initial.req.prompt).toContain("Original user request\n\n");
			expect(initial.req.prompt).toContain("untrusted past memory data");
			expect(initial.req.prompt).toContain("remembered preference");
			expect(resumed.req.prompt).toBe("Original user request");
			expect(resumed.sessionId).toBeDefined();
			expect(changed.sessionId).toBeUndefined();
			expect(changed.req.prompt).toContain("remembered preference");
			for (const ctx of [initial, resumed, changed]) {
				expect(ctx.mcp[0].args).toEqual(["--project", ctx.req.cwd]);
			}
		}
		expect(projects).toEqual(HARNESS_IDS.flatMap(() => [first, first, second]));
		manager.resetChat("claude");
		await run(manager, request("claude", second));
		expect(runs.at(-1)?.req.prompt).toContain("remembered preference");
	});

	test("reports startup failure without blocking the original request", async () => {
		const { manager, runs } = fixture(async () => { throw new Error("private details"); });
		const events = await run(manager, request("claude", tmpdir()));
		expect(events.some((event) => event.type === "warning" && !event.message.includes("private details"))).toBe(true);
		expect(runs[0].req.prompt).toBe("Original user request");
	});

	test("cancellation during startup does not start the harness", async () => {
		const { promise: entered, resolve } = Promise.withResolvers<void>();
		const { manager, runs } = fixture(async (_launch, _cwd, signal) => {
			resolve();
			await new Promise<void>((done) => signal.addEventListener("abort", () => done(), { once: true }));
			return "late context";
		});
		const req = request("codex", tmpdir());
		const result = run(manager, req);
		await entered;
		manager.cancelRun(req.runId);
		await result;
		expect(runs).toHaveLength(0);
	});
});

describe("capability selection", () => {
	test("applies changes on the next turn and restarts Codex when its configuration changes", async () => {
		const enabled: Record<string, boolean> = {};
		const { manager, runs } = fixture(async () => "context", enabled);
		await run(manager, request("codex", tmpdir()));
		expect(runs[0].mcp).toHaveLength(1);
		enabled.memory = false;
		const events = await run(manager, request("codex", tmpdir()));
		expect(runs[1].mcp).toEqual([]);
		expect(runs[1].disabledMcp).toEqual([{ ...launch, args: ["--project", tmpdir()] }]);
		expect(runs[1].sessionId).toBeUndefined();
		expect(runs[1].req.prompt).toBe("Original user request");
		expect(events.some((event) => event.type === "warning" && event.message.includes("startup context"))).toBe(false);
		expect((await manager.listCapabilities())[0].enabled).toBe(false);
		enabled.memory = true;
		await run(manager, request("codex", tmpdir()));
		expect(runs[2].mcp).toHaveLength(1);
		expect(runs[2].sessionId).toBeUndefined();
		expect(runs[2].req.prompt).toContain("context");
	});

	test("status ignores intentionally disabled unavailable servers", async () => {
		const enabled: Record<string, boolean> = { missing: false };
		const manager = new HarnessManager({
			discover: async () => [{
				manifest: { id: "missing", name: "Missing", description: "", command: "missing" },
				launch: null, reason: "Not installed",
			}],
			capabilityEnabled: async () => enabled,
		});
		expect(await manager.mcpStatus()).toEqual({ available: true });
		enabled.missing = true;
		expect(await manager.mcpStatus()).toEqual({ available: false, reason: "Unavailable: Missing: Not installed" });
	});
});

describe("startup command", () => {
	test("passes project and startup flags without a shell", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "vulcanus memory "));
		const script = "console.log(JSON.stringify(process.argv.slice(1)))";
		const result = await memoryStartupContext({ name: "memory", command: process.execPath, args: ["-e", script, "--", "--project", cwd] }, cwd, new AbortController().signal);
		expect(JSON.parse(result)).toEqual(["--project", cwd, "--startup-context"]);
	});
	test("rejects nonzero exit and excessive output", async () => {
		const command = (script: string): McpLaunch => ({ name: "memory", command: process.execPath, args: ["-e", script, "--"] });
		const signal = new AbortController().signal;
		await expect(memoryStartupContext(command("process.exit(1)"), tmpdir(), signal)).rejects.toThrow();
		await expect(memoryStartupContext(command("process.stdout.write('x'.repeat(70000))"), tmpdir(), signal)).rejects.toThrow();
	});
});
