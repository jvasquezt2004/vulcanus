import type { ChatMessage, ChatSummary, SavedChat } from "./chats";
import type { DirListing, FileServerInfo, FsResult } from "./files";
import type {
	AppSettings,
	Capability,
	ChatEvent,
	HarnessId,
	HarnessInfo,
	ModelCatalog,
	RunRequest,
	SandboxStatus,
	SkillCatalog,
	SkillDetail,
	NewSkill,
} from "./harness";

/** JSON request contracts between the Tauri Rust host and React. */
export type AppRPC = {
			listHarnesses: { params: {}; response: HarnessInfo[] };
			listCapabilities: { params: {}; response: Capability[] };
			listSkills: { params: {}; response: SkillCatalog };
			readSkill: { params: { id: string }; response: SkillDetail };
			createSkill: { params: NewSkill; response: { id: string } };
			/** Opens a native folder picker; null means the user cancelled. */
			importSkill: { params: {}; response: { id: string | null } };
			sandboxStatus: { params: {}; response: SandboxStatus };
			/** Explicitly provisions the sandbox's Python environment; may download packages. */
			prepareSandbox: { params: {}; response: SandboxStatus };
			/** Aborts a running `prepareSandbox`; resolves to whether one was running. */
			cancelSandboxPrepare: { params: {}; response: boolean };
			/** Asks the harness itself for its current models; `refresh` bypasses the cache. */
			listModels: {
				params: { harness: HarnessId; refresh?: boolean };
				response: ModelCatalog;
			};
			/** Starts a turn. Events arrive as `chatEvent` messages, ending in finish/error. */
			startRun: { params: RunRequest; response: { ok: true } };
			cancelRun: { params: { runId: string }; response: { ok: true } };
			// ---- saved chats ----
			/** Every saved chat, most recently active first. */
			listChats: { params: {}; response: ChatSummary[] };
			/** A saved chat with its transcript; `null` if it was deleted. */
			loadChat: { params: { chatId: string }; response: SavedChat | null };
			/** Replaces a chat's transcript, after a turn ends. `ok: false` if the chat was never recorded. */
			saveMessages: { params: { chatId: string; messages: ChatMessage[] }; response: { ok: boolean } };
			deleteChat: { params: { chatId: string }; response: { ok: true } };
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

export interface HostEvents {
	chatEvent: { runId: string; event: ChatEvent };
	dirChanged: { path: string };
}

export type HostApi = {
	[K in keyof AppRPC]: (params: AppRPC[K]["params"]) => Promise<AppRPC[K]["response"]>;
};
