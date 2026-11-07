import * as React from "react";
import type { DirEntry } from "../../shared/files";

export interface DragState {
	paths: string[];
	label: string;
	x: number;
	y: number;
}

const THRESHOLD = 6;

/**
 * Pointer-based drag to move. HTML5 drag-and-drop is unreliable inside the scaled, panned board
 * and in embedded webviews, so this tracks the pointer itself. Elements with `data-drop-path`
 * (folder clippings, breadcrumb segments) are the drop targets.
 */
export function useDragMove({
	selected,
	onGrab,
	onDrop,
}: {
	selected: ReadonlySet<string>;
	/** Called when a drag starts on an entry that wasn't selected, so it becomes the selection. */
	onGrab: (entry: DirEntry) => void;
	onDrop: (paths: string[], dest: string) => void;
}) {
	const [drag, setDrag] = React.useState<DragState | null>(null);
	const [target, setTarget] = React.useState<string | null>(null);
	/** True right after a drag ends, so the click that follows it is ignored. */
	const justDragged = React.useRef(false);
	const latest = React.useRef({ selected, onGrab, onDrop });
	latest.current = { selected, onGrab, onDrop };

	const start = React.useCallback((event: React.PointerEvent, entry: DirEntry) => {
		if (event.button !== 0) return;
		const origin = { x: event.clientX, y: event.clientY };
		let active = false;
		let paths: string[] = [];
		let current: string | null = null;

		const validTarget = (x: number, y: number): string | null => {
			const el = document.elementFromPoint(x, y)?.closest("[data-drop-path]");
			if (!el) return null;
			const dest = el.getAttribute("data-drop-path") ?? "";
			// Not onto itself, into its own subtree, or the folder the items are already in.
			if (paths.some((p) => dest === p || dest.startsWith(`${p}/`))) return null;
			if (paths.every((p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") === dest)) return null;
			return dest;
		};

		const onMove = (e: PointerEvent) => {
			if (!active) {
				if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) < THRESHOLD) return;
				active = true;
				const sel = latest.current.selected;
				if (!sel.has(entry.path)) latest.current.onGrab(entry);
				paths = sel.has(entry.path) ? [...sel] : [entry.path];
			}
			current = validTarget(e.clientX, e.clientY);
			setTarget(current);
			setDrag({ paths, label: paths.length === 1 ? entry.name : `${paths.length} items`, x: e.clientX, y: e.clientY });
		};
		const finish = (commit: boolean) => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("keydown", onKey, true);
			if (active) {
				justDragged.current = true;
				setTimeout(() => (justDragged.current = false), 0);
				if (commit && current !== null) latest.current.onDrop(paths, current);
			}
			setDrag(null);
			setTarget(null);
		};
		const onUp = () => finish(true);
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				finish(false);
			}
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("keydown", onKey, true);
	}, []);

	return { drag, target, start, justDragged };
}
