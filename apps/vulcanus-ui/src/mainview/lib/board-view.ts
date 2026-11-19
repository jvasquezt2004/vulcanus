import * as React from "react";
import type { DirEntry } from "../../shared/files";

/**
 * How much each card shows: Large is the full card (picture, excerpt, details), Medium the same at
 * about three quarters, Small a compact tile (picture and name). Same geometry as the macOS app.
 */
export type Density = "large" | "medium" | "small";

export const DENSITIES: { id: Density; title: string; key: string }[] = [
	{ id: "large", title: "Large", key: "1" },
	{ id: "medium", title: "Medium", key: "2" },
	{ id: "small", title: "Small", key: "3" },
];

export interface Geometry {
	/** Column width, horizontal gap, vertical rhythm and the odd columns' head start. */
	column: number;
	gap: number;
	spacing: number;
	oddOffset: number;
	maxColumns: number;
	/** Card widths scale with the column. */
	scale: number;
}

export const GEOMETRY: Record<Density, Geometry> = {
	large: { column: 232, gap: 34, spacing: 36, oddOffset: 30, maxColumns: 6, scale: 1 },
	medium: { column: 176, gap: 26, spacing: 28, oddOffset: 22, maxColumns: 8, scale: 0.76 },
	small: { column: 124, gap: 20, spacing: 24, oddOffset: 14, maxColumns: 12, scale: 124 / 232 },
};

/**
 * How the board orders a folder. "As it happens" keeps the agent's new files on top and every
 * card where it landed; the others are strict orders that re-flow when files change.
 */
export type Sort = "live" | "name" | "kind" | "date" | "size";

export const SORTS: { id: Sort; title: string }[] = [
	{ id: "live", title: "As It Happens" },
	{ id: "name", title: "Name" },
	{ id: "kind", title: "Kind" },
	{ id: "date", title: "Date Modified" },
	{ id: "size", title: "Size" },
];

const KINDS: DirEntry["kind"][] = ["folder", "image", "video", "audio", "pdf", "text", "html", "archive", "other"];
const byName = (a: DirEntry, b: DirEntry) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** The board's order. Strict orders keep folders first (as file managers do), except by date. */
export function arrange(entries: DirEntry[], fresh: ReadonlySet<string>, sort: Sort = "live"): DirEntry[] {
	const list = [...entries];
	const foldersFirst = (a: DirEntry, b: DirEntry) => Number(b.kind === "folder") - Number(a.kind === "folder");
	switch (sort) {
		case "live": {
			const rank = (e: DirEntry) => (fresh.has(e.path) ? 0 : e.kind === "folder" ? 1 : 2);
			return list.sort((a, b) => rank(a) - rank(b) || (a.kind === "folder" && b.kind === "folder" ? byName(a, b) : b.mtimeMs - a.mtimeMs));
		}
		case "name":
			return list.sort((a, b) => foldersFirst(a, b) || byName(a, b));
		case "kind":
			return list.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || byName(a, b));
		case "date":
			return list.sort((a, b) => b.mtimeMs - a.mtimeMs || byName(a, b));
		case "size":
			return list.sort((a, b) => foldersFirst(a, b) || (a.kind === "folder" ? (b.children ?? 0) - (a.children ?? 0) : b.size - a.size) || byName(a, b));
	}
}

/** A view preference remembered on this machine only (not in the settings shared with the macOS app). */
function usePreference<T extends string>(key: string, initial: T, allowed: readonly T[]): [T, (value: T) => void] {
	const [value, setValue] = React.useState<T>(() => {
		// Development aid: `?board.density=small` previews a value without saving it.
		const preview = import.meta.env.DEV ? (new URLSearchParams(location.search).get(key) as T | null) : null;
		if (preview && allowed.includes(preview)) return preview;
		try {
			const stored = localStorage.getItem(key) as T | null;
			return stored && allowed.includes(stored) ? stored : initial;
		} catch {
			return initial;
		}
	});
	const set = React.useCallback(
		(next: T) => {
			setValue(next);
			try {
				localStorage.setItem(key, next);
			} catch {
				// Private mode or blocked storage: the choice lasts for this session.
			}
		},
		[key],
	);
	return [value, set];
}

export function useBoardView() {
	const [density, setDensity] = usePreference<Density>("board.density", "large", ["large", "medium", "small"]);
	const [sort, setSort] = usePreference<Sort>("board.sort", "live", ["live", "name", "kind", "date", "size"]);
	return { density, setDensity, sort, setSort };
}
