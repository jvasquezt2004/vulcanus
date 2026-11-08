import type { DirEntry } from "../../shared/files";

/** URL that streams a file of the working folder through the native loopback server. */
export function fileUrl(base: string, path: string): string {
	if (base.startsWith("mock:")) return mockFileUrl(path);
	return `${base}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

// Filled by the dev-only mock bridge; empty in the real app.
const mockUrls = new Map<string, string>();
export function registerMockUrl(path: string, url: string) {
	mockUrls.set(path, url);
}
function mockFileUrl(path: string): string {
	return mockUrls.get(path) ?? "";
}
/** Dev mock only: reads the blob URL registered for a path (so moves can carry it along). */
export function getMockUrl(path: string): string | undefined {
	return mockUrls.get(path);
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const units = ["KB", "MB", "GB"];
	let value = bytes / 1024;
	let i = 0;
	while (value >= 1024 && i < units.length - 1) {
		value /= 1024;
		i++;
	}
	return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}

export function formatDuration(seconds: number): string {
	if (!Number.isFinite(seconds)) return "0:00";
	const m = Math.floor(seconds / 60);
	const s = Math.floor(seconds % 60);
	return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatAgo(mtimeMs: number, now = Date.now()): string {
	const s = Math.max(0, Math.round((now - mtimeMs) / 1000));
	if (s < 10) return "just now";
	if (s < 60) return `${s}s ago`;
	if (s < 3600) return `${Math.floor(s / 60)}m ago`;
	if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
	return new Date(mtimeMs).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Fresh first, then folders, then files newest first: what just happened is at the top. */
export function arrange(entries: DirEntry[], fresh: ReadonlySet<string>): DirEntry[] {
	const rank = (e: DirEntry) => (fresh.has(e.path) ? 0 : e.kind === "folder" ? 1 : 2);
	return [...entries].sort((a, b) => rank(a) - rank(b) || (a.kind === "folder" && b.kind === "folder" ? a.name.localeCompare(b.name) : b.mtimeMs - a.mtimeMs));
}
