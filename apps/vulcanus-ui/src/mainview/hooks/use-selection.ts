import * as React from "react";
import type { DirEntry } from "../../shared/files";

export interface Selection {
	selected: ReadonlySet<string>;
	/** Explorer rules: plain click selects one, ctrl/cmd toggles, shift extends from the anchor. */
	click: (entry: DirEntry, mods: { ctrl: boolean; shift: boolean }) => void;
	set: (paths: string[]) => void;
	selectAll: () => void;
	clear: () => void;
}

/** Selection over the entries on screen, in the order they're arranged. Pruned as entries vanish. */
export function useSelection(entries: DirEntry[], resetKey: string): Selection {
	const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());
	const anchor = React.useRef<string | null>(null);

	React.useEffect(() => {
		setSelected(new Set());
		anchor.current = null;
	}, [resetKey]);

	// Entries that disappeared (deleted, moved) can't stay selected.
	React.useEffect(() => {
		setSelected((prev) => {
			if (prev.size === 0) return prev;
			const alive = new Set(entries.map((e) => e.path));
			const kept = [...prev].filter((p) => alive.has(p));
			return kept.length === prev.size ? prev : new Set(kept);
		});
	}, [entries]);

	return {
		selected,
		click: (entry, { ctrl, shift }) => {
			if (shift && anchor.current) {
				const from = entries.findIndex((e) => e.path === anchor.current);
				const to = entries.findIndex((e) => e.path === entry.path);
				if (from >= 0 && to >= 0) {
					const [lo, hi] = from < to ? [from, to] : [to, from];
					const range = entries.slice(lo, hi + 1).map((e) => e.path);
					setSelected(ctrl ? new Set([...selected, ...range]) : new Set(range));
					return;
				}
			}
			anchor.current = entry.path;
			if (ctrl) {
				const next = new Set(selected);
				if (!next.delete(entry.path)) next.add(entry.path);
				setSelected(next);
			} else setSelected(new Set([entry.path]));
		},
		set: (paths) => {
			anchor.current = paths[0] ?? null;
			setSelected(new Set(paths));
		},
		selectAll: () => setSelected(new Set(entries.map((e) => e.path))),
		clear: () => {
			anchor.current = null;
			setSelected(new Set());
		},
	};
}
