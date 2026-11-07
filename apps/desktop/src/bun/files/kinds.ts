import type { FileKind } from "../../shared/files";

const EXTENSIONS: Record<Exclude<FileKind, "folder" | "other">, string[]> = {
	image: ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "ico"],
	audio: ["mp3", "wav", "flac", "ogg", "oga", "opus", "m4a", "aac", "wma", "aiff"],
	video: ["mp4", "webm", "mov", "mkv", "m4v", "ogv", "avi"],
	pdf: ["pdf"],
	archive: ["zip", "tar", "gz", "tgz", "bz2", "tbz2", "xz", "txz", "zst", "7z", "rar"],
	text: [
		"txt", "md", "markdown", "json", "jsonl", "csv", "tsv", "log", "yaml", "yml", "toml", "ini", "xml", "html", "css",
		"js", "mjs", "ts", "tsx", "jsx", "py", "rs", "go", "sh", "sql", "srt", "vtt", "env", "lock",
	],
};

const BY_EXT = new Map<string, FileKind>();
for (const [kind, list] of Object.entries(EXTENSIONS)) for (const ext of list) BY_EXT.set(ext, kind as FileKind);

export function extensionOf(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function kindOf(name: string, isDir: boolean): FileKind {
	if (isDir) return "folder";
	return BY_EXT.get(extensionOf(name)) ?? "other";
}

const MIME: Record<string, string> = {
	svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
	avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon",
	mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg",
	m4a: "audio/mp4", aac: "audio/aac", aiff: "audio/aiff",
	mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", m4v: "video/mp4", ogv: "video/ogg", mkv: "video/x-matroska",
	pdf: "application/pdf", json: "application/json", html: "text/plain",
};

/** Content type for serving. HTML is served as plain text so a viewed file can never run script. */
export function mimeOf(name: string): string {
	const ext = extensionOf(name);
	if (MIME[ext]) return MIME[ext];
	return BY_EXT.get(ext) === "text" ? "text/plain; charset=utf-8" : "application/octet-stream";
}
