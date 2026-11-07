import type { RPCSchema } from "electrobun/view";
import type { DirListing, FileServerInfo, FsResult } from "./files";
import type {
	AppSettings,
	Capability,
	ChatEvent,
	HarnessId,
	HarnessInfo,
	ModelCatalog,
	RunRequest,
} from "./harness";

/** Typed RPC between the Bun main process (`bun`) and the webview (`webview`). */
export type AppRPC = {
	bun: RPCSchema<{
		requests: {
			listHarnesses: { params: {}; response: HarnessInfo[] };
			listCapabilities: { params: {}; response: Capability[] };
			/** Asks the harness itself for its current models; `refresh` bypasses the cache. */
			listModels: {
				params: { harness: HarnessId; refresh?: boolean };
				response: ModelCatalog;
			};
			/** Starts a turn. Events arrive as `chatEvent` messages, ending in finish/error. */
			startRun: { params: RunRequest; response: { ok: true } };
			cancelRun: { params: { runId: string }; response: { ok: true } };
			/** Forgets the harness session of a conversation (new chat). */
			resetChat: { params: { chatId: string }; response: { ok: true } };
			/** Whether all enabled discovered MCP servers can be launched. */
			mcpStatus: { params: {}; response: { available: boolean; reason?: string } };
			/** Lists a folder of the working folder (`path` is relative; "" is the root). */
			listDir: { params: { path: string }; response: DirListing };
			/** Starts watching the folder on screen; changes arrive as `dirChanged`. */
			watchDir: { params: { path: string }; response: { ok: true } };
			/** Base URL of the localhost server that streams files from the working folder. */
			fileServer: { params: {}; response: FileServerInfo };
			/** Opens a file or folder of the working folder with the system's default app. */
			openPath: { params: { path: string }; response: { ok: boolean } };
			// ---- file operations on the working folder; paths are relative to it ----
			fsCreateFolder: { params: { parent: string; name: string }; response: FsResult<string> };
			fsCreateFile: { params: { parent: string; name: string }; response: FsResult<string> };
			fsRename: { params: { path: string; name: string }; response: FsResult<string> };
			fsMove: { params: { paths: string[]; dest: string }; response: FsResult<string[]> };
			fsCopy: { params: { paths: string[]; dest: string }; response: FsResult<string[]> };
			/** Moves to the system trash, so it can be undone from there. */
			fsTrash: { params: { paths: string[] }; response: FsResult<null> };
			fsCompress: { params: { paths: string[]; name: string }; response: FsResult<string> };
			fsExtract: { params: { path: string }; response: FsResult<string> };
			/** Shows the entry in the system file manager. */
			fsReveal: { params: { path: string }; response: { ok: boolean } };
			/** What the webview can do on this machine (probed, not assumed). */
			capabilities: { params: {}; response: { media: boolean; mediaHint?: string } };
			pickFolder: { params: {}; response: { path: string | null } };
			getSettings: { params: {}; response: AppSettings };
			saveSettings: { params: Partial<AppSettings>; response: AppSettings };
		};
		messages: {};
	}>;
	webview: RPCSchema<{
		requests: {};
		messages: {
			chatEvent: { runId: string; event: ChatEvent };
			/** The watched folder changed on disk (`path` as given to `watchDir`). */
			dirChanged: { path: string };
		};
	}>;
};
