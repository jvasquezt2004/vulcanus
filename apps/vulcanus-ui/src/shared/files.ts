/** How the board and viewer treat a file. Decided from the extension by the Rust host. */
export type FileKind = "folder" | "image" | "audio" | "video" | "pdf" | "html" | "text" | "archive" | "other";

export interface DirEntry {
	name: string;
	/** Path relative to the working folder, `/`-separated. */
	path: string;
	kind: FileKind;
	/** Lowercase extension without the dot ("" for folders and extensionless files). */
	ext: string;
	size: number;
	mtimeMs: number;
	/** Number of entries inside, for folders. */
	children?: number;
}

export interface DirListing {
	/** Folder shown, relative to the working folder ("" is the root). */
	path: string;
	entries: DirEntry[];
	/** True when the folder holds more than the board will show. */
	truncated: boolean;
}

export interface FileServerInfo {
	/** `http://127.0.0.1:<port>/<token>`; append `/<url-encoded relative path>` to read a file. */
	base: string;
}

/** Outcome of a file operation. Failures carry a message meant for the person, not a stack. */
export type FsResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Archive formats `extract` can open (bsdtar reads all of these). */
export const ARCHIVE_EXTENSIONS = ["zip", "tar", "gz", "tgz", "bz2", "tbz2", "xz", "txz", "zst", "7z", "rar"] as const;
