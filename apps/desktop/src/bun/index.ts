import { BrowserView, BrowserWindow, Updater, Utils } from "electrobun/main";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { FsResult } from "../shared/files";
import { errorMessage } from "../shared/errors";
import type { AppRPC } from "../shared/rpc";
import { ChatStore } from "./db/chat-store";
import { openDatabase } from "./db/database";
import { HarnessManager } from "./harness/manager";
import { discoverMcps } from "./harness/mcp/discover";
import { Workspace } from "./files/workspace";
import { disableGtkPortal, probeMedia } from "./linux";
import { loadSettings, saveSettings } from "./settings";

disableGtkPortal();

const DEV_SERVER_PORT = 5173;
const DEV_SERVER_URL = `http://localhost:${DEV_SERVER_PORT}`;

// Check if Vite dev server is running for HMR
async function getMainViewUrl(): Promise<string> {
	const channel = await Updater.localInfo.channel();
	if (channel === "dev") {
		try {
			await fetch(DEV_SERVER_URL, { method: "HEAD" });
			console.log(`HMR enabled: Using Vite dev server at ${DEV_SERVER_URL}`);
			return DEV_SERVER_URL;
		} catch {
			console.log(
				"Vite dev server not running. Run 'hutch run dev:hmr' for HMR support.",
			);
		}
	}
	return "views://mainview/index.html";
}

mkdirSync(Utils.paths.userData, { recursive: true });
const db = openDatabase(join(Utils.paths.userData, "vulcanus.db"));
const chats = new ChatStore(db);

const harnesses = new HarnessManager({
	chats,
	capabilityEnabled: async () => (await loadSettings()).capabilityEnabled,
	discover: (cwd) => discoverMcps(cwd, undefined, join(Utils.paths.userData, "capabilities")),
});
const workspace = new Workspace(
	(path) => rpc.send.dirChanged({ path }),
	(absolute) => {
		if (!Utils.moveToTrash(absolute)) throw new Error("The system trash refused that item.");
	},
);

/** Runs a file operation and turns a thrown error into a message for the person. */
async function guard<T>(work: () => Promise<T>): Promise<FsResult<T>> {
	try {
		return { ok: true, value: await work() };
	} catch (error) {
		return { ok: false, error: errorMessage(error) };
	}
}
void loadSettings().then((settings) => workspace.setRoot(settings.cwd));

const rpc = BrowserView.defineRPC<AppRPC>({
	maxRequestTime: 120_000,
	handlers: {
		requests: {
			listHarnesses: () => harnesses.listHarnesses(),
			listCapabilities: () => harnesses.listCapabilities(),
			listModels: ({ harness, refresh }) => harnesses.listModels(harness, refresh),
			startRun: (req) => {
				harnesses.startRun(req, (runId, event) => rpc.send.chatEvent({ runId, event }));
				return { ok: true };
			},
			cancelRun: ({ runId }) => {
				harnesses.cancelRun(runId);
				return { ok: true };
			},
			listChats: () => chats.list(),
			loadChat: ({ chatId }) => chats.load(chatId),
			saveMessages: ({ chatId, messages }) => ({ ok: chats.saveMessages(chatId, messages) }),
			deleteChat: ({ chatId }) => {
				chats.delete(chatId);
				return { ok: true };
			},
			mcpStatus: () => harnesses.mcpStatus(),
			pickFolder: async () => {
				try {
					const settings = await loadSettings();
					const [path] = await Utils.openFileDialog({
						startingFolder: settings.cwd ?? Utils.paths.home,
						canChooseFiles: false,
						canChooseDirectory: true,
						allowsMultipleSelection: false,
					});
					return { path: path ?? null };
				} catch (error) {
					console.error("Folder dialog failed:", error);
					return { path: null };
				}
			},
			capabilities: async () => {
				const media = await probeMedia();
				return { media: media.available, mediaHint: media.hint };
			},
			getSettings: () => loadSettings(),
			saveSettings: async (patch) => {
				const next = await saveSettings(patch);
				if ("cwd" in patch) workspace.setRoot(next.cwd);
				return next;
			},
			listDir: ({ path }) => workspace.list(path),
			watchDir: ({ path }) => {
				workspace.watchDir(path);
				return { ok: true };
			},
			fileServer: () => workspace.fileServer(),
			fsCreateFolder: ({ parent, name }) => guard(() => workspace.createFolder(parent, name)),
			fsCreateFile: ({ parent, name }) => guard(() => workspace.createFile(parent, name)),
			fsRename: ({ path, name }) => guard(() => workspace.renameEntry(path, name)),
			fsMove: ({ paths, dest }) => guard(() => workspace.move(paths, dest)),
			fsCopy: ({ paths, dest }) => guard(() => workspace.copy(paths, dest)),
			fsTrash: ({ paths }) => guard(async () => (await workspace.moveToTrash(paths), null)),
			fsCompress: ({ paths, name }) => guard(() => workspace.compress(paths, name)),
			fsExtract: ({ path }) => guard(() => workspace.extract(path)),
			fsReveal: ({ path }) => {
				const absolute = workspace.absolute(path);
				if (!absolute) return { ok: false };
				Utils.showItemInFolder(absolute);
				return { ok: true };
			},
			openPath: ({ path }) => {
				const absolute = workspace.absolute(path);
				return { ok: absolute ? Utils.openPath(absolute) : false };
			},
		},
		messages: {},
	},
});

// Create the main application window
const url = await getMainViewUrl();

new BrowserWindow({
	title: "Vulcanus",
	url,
	rpc,
	frame: {
		width: 1440,
		height: 900,
		x: 200,
		y: 120,
	},
});

process.on("exit", () => {
	harnesses.dispose();
	workspace.dispose();
	db.close();
});
console.log("Vulcanus desktop started!");
