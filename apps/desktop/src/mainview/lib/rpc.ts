import { Electroview } from "electrobun/view";
import type { ChatEvent } from "../../shared/harness";
import type { AppRPC } from "../../shared/rpc";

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

/** Hooks the dev-only mock bridge uses to push the same messages the Bun process would. */
export const emit = {
	chatEvent: (runId: string, event: ChatEvent) => listeners.get(runId)?.(event),
	dirChanged: (path: string) => dirListeners.forEach((l) => l(path)),
};

type Api = ReturnType<typeof createReal>;

function createReal() {
	const rpc = Electroview.defineRPC<AppRPC>({
		maxRequestTime: 120_000,
		handlers: {
			requests: {},
			messages: {
				chatEvent: ({ runId, event }) => emit.chatEvent(runId, event),
				dirChanged: ({ path }) => emit.dirChanged(path),
			},
		},
	});
	new Electroview({ rpc });
	return rpc.request;
}

// Outside Electrobun (a plain browser running `vite`), dev builds fall back to an in-memory
// mock so the UI can be previewed. Production builds never include it.
const insideElectrobun = typeof (window as { __electrobunWebviewId?: unknown }).__electrobunWebviewId !== "undefined";

// The real client is a Proxy that answers every property, `then` included. Resolving a promise
// with it directly would make the promise call `.then` as an RPC request that never returns, so
// it is boxed in a plain object first.
const implementation: Promise<{ api: Api }> =
	import.meta.env.DEV && !insideElectrobun
		? import("../dev/mock-bridge").then((m) => ({ api: m.createMockApi() as unknown as Api }))
		: Promise.resolve({ api: createReal() });

/** Typed calls into the Bun main process. */
export const api = new Proxy({} as Api, {
	get:
		(_target, name: string) =>
		(...args: unknown[]) =>
			implementation.then(({ api: impl }) => (impl as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!(...args)),
});
