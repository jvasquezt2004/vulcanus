import type { ChatEvent, HarnessInfo, ModelInfo } from "../../shared/harness";
import { runJsonCli } from "./cli-run";
import { asArray, asRecord, asString, capture, which } from "./process";
import { effortOption, type HarnessAdapter, type RunContext } from "./types";

/**
 * Translates `opencode run --format json` events into `ChatEvent`s. OpenCode reports each
 * part once it is complete (no token deltas), so text arrives as a single delta.
 */
export class OpenCodeStreamMapper {
	private sessionSent = false;
	private seen = new Map<string, string>();
	private calls = new Set<string>();

	map(raw: unknown): ChatEvent[] {
		const event = asRecord(raw);
		const out: ChatEvent[] = [];
		const sessionId = asString(event.sessionID);
		if (sessionId && !this.sessionSent) {
			this.sessionSent = true;
			out.push({ type: "session", sessionId });
		}

		const part = asRecord(event.part);
		switch (event.type) {
			case "text":
			case "reasoning": {
				const id = asString(part.id) ?? `${event.type}:${this.seen.size}`;
				const text = asString(part.text) ?? "";
				const previous = this.seen.get(id) ?? "";
				// A part may be re-sent as it grows; only forward what is new.
				const delta = text.startsWith(previous) ? text.slice(previous.length) : text;
				this.seen.set(id, text);
				if (delta) out.push({ type: event.type === "text" ? "text-delta" : "reasoning-delta", id, delta });
				break;
			}
			case "tool_use": {
				const id = asString(part.id) ?? asString(part.partID) ?? `tool:${this.calls.size}`;
				const state = asRecord(part.state);
				const status = asString(state.status);
				if (!this.calls.has(id)) {
					this.calls.add(id);
					out.push({ type: "tool-call", id, name: asString(part.tool) ?? "tool", input: state.input ?? {} });
				}
				if (status === "completed" || status === "error") {
					out.push({
						type: "tool-result",
						id,
						output: state.output ?? state.error ?? "",
						isError: status === "error",
					});
				}
				break;
			}
			case "error": {
				const error = asRecord(event.error);
				const message = asString(asRecord(error.data).message) ?? asString(error.message) ?? asString(error.name) ?? "OpenCode reported an error";
				out.push({ type: "error", message });
				break;
			}
		}
		return out;
	}
}

export function parseOpenCodeModels(payload: unknown, defaultId?: string): ModelInfo[] {
	return asArray(asRecord(payload).data).flatMap((raw): ModelInfo[] => {
		const model = asRecord(raw);
		const providerID = asString(model.providerID);
		const modelID = asString(model.modelID);
		if (!providerID || !modelID) return [];
		if (model.enabled === false || (asString(model.status) && model.status !== "active")) return [];
		const id = `${providerID}/${modelID}`;
		const efforts = asArray(model.variants)
			.map((v) => asString(asRecord(v).id))
			.filter((v): v is string => Boolean(v));
		return [
			{
				id,
				label: asString(model.name) ?? modelID,
				group: providerID,
				efforts: efforts.map((e) => effortOption(e)),
				isDefault: id === defaultId,
			},
		];
	});
}

export class OpenCodeAdapter implements HarnessAdapter {
	readonly id = "opencode" as const;
	readonly name = "OpenCode";

	async detect(): Promise<HarnessInfo> {
		const bin = await which("opencode");
		if (!bin) return { id: this.id, name: this.name, installed: false, error: "`opencode` was not found on PATH" };
		const { stdout } = await capture([bin, "--version"], { timeoutMs: 10_000 }).catch(() => ({ stdout: "" }));
		return { id: this.id, name: this.name, installed: true, version: stdout.trim().replace(/^opencode\s*/i, "") || undefined };
	}

	/** The models OpenCode itself has enabled (providers, local runtimes...), with their variants. */
	async listModels(): Promise<ModelInfo[]> {
		const bin = await which("opencode");
		if (!bin) throw new Error("`opencode` was not found on PATH");
		const list = await capture([bin, "api", "model.list"], { timeoutMs: 30_000 });
		if (list.exitCode !== 0) throw new Error(list.stderr.trim() || "`opencode api model.list` failed");

		let defaultId: string | undefined;
		const fallback = await capture([bin, "api", "model.default"], { timeoutMs: 15_000 }).catch(() => undefined);
		if (fallback?.exitCode === 0) {
			try {
				const data = asRecord(asRecord(JSON.parse(fallback.stdout)).data);
				if (asString(data.providerID) && asString(data.modelID)) defaultId = `${data.providerID}/${data.modelID}`;
			} catch {}
		}

		const models = parseOpenCodeModels(JSON.parse(list.stdout), defaultId);
		if (models.length === 0) throw new Error("OpenCode has no enabled models. Connect a provider with `opencode auth`.");
		return models;
	}

	async run(ctx: RunContext): Promise<void> {
		const { req } = ctx;
		const bin = await which("opencode");
		if (!bin) return ctx.emit({ type: "error", message: "`opencode` was not found on PATH" });

		// `--standalone` gives this run its own server, so the per-run MCP config below applies.
		const args = [bin, "run", "--standalone", "--format", "json", "--thinking", "--auto"];
		if (req.model) args.push("-m", req.effort ? `${req.model}#${req.effort}` : req.model);
		if (ctx.sessionId) args.push("-s", ctx.sessionId);

		const env: Record<string, string> = {};
		env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
			mcp: Object.fromEntries([
				...ctx.disabledMcp.map((server) => [server.name, { type: "local", command: [server.command, ...server.args], enabled: false }]),
				...ctx.mcp.map((server) => [server.name, { type: "local", command: [server.command, ...server.args], enabled: true }]),
			]),
		});

		const mapper = new OpenCodeStreamMapper();
		await runJsonCli({
			cmd: args,
			cwd: req.cwd,
			env,
			stdin: req.prompt,
			signal: ctx.signal,
			map: (raw) => mapper.map(raw),
			emit: ctx.emit,
		});
	}
}
