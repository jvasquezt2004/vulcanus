import * as React from "react";
import type { ChatSummary } from "../../shared/chats";
import { errorMessage } from "../../shared/errors";
import type { AppSettings, EffortOption, HarnessId, HarnessInfo, ModelInfo, SandboxStatus } from "../../shared/harness";
import { DEFAULT_SETTINGS, HARNESS_IDS } from "../../shared/harness";
import { api } from "@/lib/rpc";

export interface Catalog {
	status: "loading" | "ready" | "error";
	models: ModelInfo[];
	error?: string;
}

export interface HarnessState {
	ready: boolean;
	settings: AppSettings;
	harnesses: HarnessInfo[];
	mcp: { available: boolean; reason?: string } | null;
	/** Latest known sandbox readiness; `null` until the first check finishes. */
	sandbox: SandboxStatus | null;
	setSandbox: (status: SandboxStatus) => void;
	/** Live models per harness, each asked of the harness itself. */
	catalogs: Record<HarnessId, Catalog>;
	/** The active harness' selected model and effort. */
	harness?: HarnessInfo;
	model?: ModelInfo;
	effort?: EffortOption;
	/** Picks a model, switching harness when it belongs to another one. */
	selectModel: (harness: HarnessId, modelId: string) => void;
	setCwd: (cwd: string) => void;
	/** Switches to a saved chat's harness, folder, model and effort. */
	restoreChat: (chat: ChatSummary) => void;
	/** `undefined` lets the harness use its own default effort. */
	setEffort: (id: string | undefined) => void;
	refreshModels: (harness: HarnessId) => void;
	refreshCapabilities: () => void;
	refreshRuntime: () => Promise<void>;
}

const idle = (): Catalog => ({ status: "loading", models: [] });
const emptyCatalogs = () => Object.fromEntries(HARNESS_IDS.map((id) => [id, idle()])) as Record<HarnessId, Catalog>;

/**
 * Loads settings and detects the harnesses, then asks every installed harness for its live
 * models. Nothing about models is hardcoded here: whatever a harness reports is offered.
 */
export function useHarness(): HarnessState {
	const [settings, setSettings] = React.useState<AppSettings>(DEFAULT_SETTINGS);
	const [ready, setReady] = React.useState(false);
	const [harnesses, setHarnesses] = React.useState<HarnessInfo[]>([]);
	const [mcp, setMcp] = React.useState<HarnessState["mcp"]>(null);
	const [sandbox, setSandbox] = React.useState<SandboxStatus | null>(null);
	const [catalogs, setCatalogs] = React.useState(emptyCatalogs);

	const persist = React.useCallback((patch: Partial<AppSettings>) => {
		setSettings((current) => ({ ...current, ...patch }));
		void api.saveSettings(patch);
	}, []);

	const refreshCapabilities = React.useCallback(() => {
		void api.mcpStatus({}).then(setMcp);
	}, []);

	const load = React.useCallback((id: HarnessId, refresh: boolean) => {
		setCatalogs((c) => ({ ...c, [id]: { status: "loading", models: c[id].models } }));
		return api
			.listModels({ harness: id, refresh })
			.then((catalog) => setCatalogs((c) => ({ ...c, [id]: { status: "ready", models: catalog.models } })))
			.catch((error: unknown) =>
				setCatalogs((c) => ({ ...c, [id]: { status: "error", models: [], error: errorMessage(error) } })),
			);
	}, []);

	const refreshRuntime = React.useCallback(async () => {
		const [found, status] = await Promise.all([api.listHarnesses({}), api.mcpStatus({})]);
		setHarnesses(found);
		setMcp(status);
		await Promise.all(found.map((h) => {
			if (h.installed) return load(h.id, true);
			setCatalogs((c) => ({ ...c, [h.id]: { status: "error", models: [], error: h.error } }));
			return Promise.resolve();
		}));
	}, [load]);

	// The host prepares the sandbox at launch; follow it, then reload harnesses and models.
	const preparing = sandbox?.preparing === true;
	React.useEffect(() => {
		if (!preparing) return;
		let active = true;
		const timer = window.setInterval(() => {
			void api.sandboxStatus({}).then(async (status) => {
				if (!active || status.preparing) return;
				window.clearInterval(timer);
				setSandbox(status);
				if (status.supported && status.ready) await refreshRuntime().catch(() => undefined);
			}).catch(() => undefined);
		}, 1500);
		return () => { active = false; window.clearInterval(timer); };
	}, [preparing, refreshRuntime]);

	React.useEffect(() => {
		// Independent of discovery: the probe can take a moment and must not delay the chat.
		void api.sandboxStatus({}).then(setSandbox).catch(() => setSandbox(null));
		void Promise.all([api.getSettings({}), api.listHarnesses({}), api.mcpStatus({})]).then(([saved, found, status]) => {
			setSettings(saved);
			setHarnesses(found);
			setMcp(status);
			setReady(true);
			for (const h of found) {
				if (h.installed) load(h.id, false);
				else setCatalogs((c) => ({ ...c, [h.id]: { status: "error", models: [], error: h.error } }));
			}
		});
	}, [load]);

	const active = settings.harness;
	const selection = settings.selections[active];
	const models = catalogs[active].models;
	const model = models.find((m) => m.id === selection?.model) ?? models.find((m) => m.isDefault) ?? models[0];
	const effort = model?.efforts.find((e) => e.id === selection?.effort);

	return {
		ready,
		settings,
		harnesses,
		mcp,
		sandbox,
		setSandbox,
		catalogs,
		harness: harnesses.find((h) => h.id === active),
		model,
		effort,
		selectModel: (harness, modelId) =>
			// A new model may not offer the previous effort level, so the effort resets with it.
			persist({ harness, selections: { ...settings.selections, [harness]: { model: modelId } } }),
		setCwd: (cwd) => persist({ cwd }),
		restoreChat: ({ harness, cwd, model, effort }) =>
			persist({ harness, cwd, selections: { ...settings.selections, [harness]: { model, effort } } }),
		setEffort: (id) => persist({ selections: { ...settings.selections, [active]: { ...selection, effort: id } } }),
		refreshModels: (id) => load(id, true),
		refreshCapabilities,
		refreshRuntime,
	};
}
