import type { ChatEvent, ModelInfo } from "../../shared/harness";
import { effortOption, JsonLinesHarness, type Invocation, type RunContext } from "./adapter";
import { openCodeMcpConfig } from "./mcp/config";
import { TurnTracker } from "./turn-tracker";
import { asArray, asRecord, asString, asStrings, tryParse } from "./util/json";
import { capture } from "./util/process";

/**
 * Translates `opencode run --format json` events into `ChatEvent`s. OpenCode reports each
 * part once it is complete or re-sends it as it grows (no token deltas).
 */
export class OpenCodeStreamMapper {
	private turn = new TurnTracker();
	private sessionSent = false;
	private parts = 0;

	map(raw: unknown): ChatEvent[] {
		const event = asRecord(raw);
		const part = asRecord(event.part);
		const out: ChatEvent[] = [];

		const sessionId = asString(event.sessionID);
		if (sessionId && !this.sessionSent) {
			this.sessionSent = true;
			out.push({ type: "session", sessionId });
		}

		switch (event.type) {
			case "text":
			case "reasoning": {
				const id = asString(part.id) ?? `${event.type}:${this.parts++}`;
				const delta = this.turn.growth(id, asString(part.text) ?? "");
				if (delta) out.push({ type: event.type === "text" ? "text-delta" : "reasoning-delta", id, delta });
				break;
			}
			case "tool_use": {
				const id = asString(part.id) ?? asString(part.partID) ?? `tool:${this.parts++}`;
				const state = asRecord(part.state);
				out.push(...this.turn.toolCall(id, asString(part.tool) ?? "tool", state.input ?? {}));
				if (state.status === "completed" || state.status === "error") {
					out.push({ type: "tool-result", id, output: state.output ?? state.error ?? "", isError: state.status === "error" });
				}
				break;
			}
			case "error": {
				const error = asRecord(event.error);
				const message = asString(asRecord(error.data).message) ?? asString(error.message) ?? asString(error.name);
				out.push({ type: "error", message: message ?? "OpenCode reported an error" });
				break;
			}
		}
		return out;
	}
}

/** `opencode api model.list` output; `defaultId` is `provider/model`. */
export function parseOpenCodeModels(payload: unknown, defaultId?: string): ModelInfo[] {
	return asArray(asRecord(payload).data).flatMap((raw): ModelInfo[] => {
		const model = asRecord(raw);
		const provider = asString(model.providerID);
		const modelId = asString(model.modelID);
		if (!provider || !modelId) return [];
		if (model.enabled === false || (asString(model.status) && model.status !== "active")) return [];
		const id = `${provider}/${modelId}`;
		const variants = asStrings(asArray(model.variants).map((variant) => asRecord(variant).id));
		return [{ id, label: asString(model.name) ?? modelId, group: provider, efforts: variants.map((v) => effortOption(v)), isDefault: id === defaultId }];
	});
}

export class OpenCodeAdapter extends JsonLinesHarness {
	readonly id = "opencode" as const;
	readonly name = "OpenCode";
	protected readonly bin = "opencode";

	/** The models OpenCode itself has enabled (providers, local runtimes...), with their variants. */
	async listModels(): Promise<ModelInfo[]> {
		const bin = await this.requireBin();
		const [list, fallback] = await Promise.all([
			capture([bin, "api", "model.list"], { timeoutMs: 30_000 }),
			capture([bin, "api", "model.default"], { timeoutMs: 15_000 }).catch(() => undefined),
		]);
		if (list.exitCode !== 0) throw new Error(list.stderr.trim() || "`opencode api model.list` failed");

		const preferred = asRecord(asRecord(fallback?.exitCode === 0 ? tryParse(fallback.stdout) : undefined).data);
		const defaultId = preferred.providerID && preferred.modelID ? `${preferred.providerID}/${preferred.modelID}` : undefined;

		const models = parseOpenCodeModels(tryParse(list.stdout), defaultId);
		if (models.length === 0) throw new Error("OpenCode has no enabled models. Connect a provider with `opencode auth`.");
		return models;
	}

	protected invocation({ req, sessionId, mcp }: RunContext): Invocation {
		// `--standalone` gives this run its own server, so the per-run MCP config applies.
		const args = ["run", "--standalone", "--format", "json", "--thinking", "--auto"];
		if (req.model) args.push("-m", req.effort ? `${req.model}#${req.effort}` : req.model);
		if (sessionId) args.push("-s", sessionId);
		return {
			args,
			env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeMcpConfig(mcp)) },
			stdin: req.prompt,
		};
	}

	protected createMapper() {
		return new OpenCodeStreamMapper();
	}
}
