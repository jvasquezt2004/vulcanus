import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ChatEvent } from "../../shared/harness";
import type { HostApi, HostEvents } from "../../shared/rpc";

type Listener = (event: ChatEvent) => void;
const listeners = new Map<string, Listener>();
const dirListeners = new Set<(path: string) => void>();

/** Receives the normalized stream of one run. Returns an unsubscribe function. */
export function onChatEvent(runId: string, listener: Listener): () => void {
	listeners.set(runId, listener);
	return () => {
		if (listeners.get(runId) === listener) listeners.delete(runId);
	};
}

/** Fires when the watched folder changes on disk. Returns an unsubscribe function. */
export function onDirChanged(listener: (path: string) => void): () => void {
	dirListeners.add(listener);
	return () => dirListeners.delete(listener);
}

/** The browser-only preview pushes the same events as the Rust host. */
export const emit = {
	chatEvent: (runId: string, event: ChatEvent) => listeners.get(runId)?.(event),
	dirChanged: (path: string) => dirListeners.forEach((l) => l(path)),
};

// Subscribe before any request can start a run, so its first events cannot be lost.
const ready = isTauri()
	? Promise.all([
			listen<HostEvents["chatEvent"]>("chatEvent", ({ payload }) => emit.chatEvent(payload.runId, payload.event)),
			listen<HostEvents["dirChanged"]>("dirChanged", ({ payload }) => emit.dirChanged(payload.path)),
		])
	: Promise.resolve([]);

if (import.meta.hot) {
	import.meta.hot.dispose(() => { void ready.then((subscriptions) => subscriptions.forEach((unsubscribe) => unsubscribe())); });
}

const preview = import.meta.env.DEV && !isTauri()
	? import("../dev/mock-bridge").then((m) => m.createMockApi())
	: null;

/** Typed calls into the Rust host. Browser previews are explicitly dev-only. */
export const api = new Proxy({} as HostApi, {
	get: (_target, name: string) => {
		if (name === "then") return undefined;
		return async (params: unknown = {}) => {
			await ready;
			if (preview) {
				const impl = await preview;
				return (impl as unknown as Record<string, (args: unknown) => unknown>)[name]!(params);
			}
			return invoke("desktop_request", { method: name, params });
		};
	},
});
