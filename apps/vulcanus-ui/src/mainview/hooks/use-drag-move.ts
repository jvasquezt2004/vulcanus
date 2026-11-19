import * as React from "react";
import type { DirEntry } from "../../shared/files";

export interface DragState {
	paths: string[];
	label: string;
	x: number;
	y: number;
	/** Over empty board of the cards' own folder: dropping places them there. */
	placing?: boolean;
	/** How far the pointer has moved since the drag began (window pixels): the cards follow it. */
	dx: number;
	dy: number;
	/** Horizontal speed (px/s), for the carried cards' sway. */
	vx: number;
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
	onSpring,
	here,
	onPlace,
}: {
	selected: ReadonlySet<string>;
	/** Holding a drag over a folder card opens it (spring-loading, as in file managers). */
	onSpring?: (folder: string) => void;
	/** The folder on screen: empty board is a drop target for it. */
	here?: () => string;
	/** Cards of this folder dropped on empty board are placed there by hand (purely visual). */
	onPlace?: (paths: string[], delta: { x: number; y: number }) => void;
	/** Called when a drag starts on an entry that wasn't selected, so it becomes the selection. */
	onGrab: (entry: DirEntry) => void;
	onDrop: (paths: string[], dest: string) => void;
}) {
	const [drag, setDrag] = React.useState<DragState | null>(null);
	const [target, setTarget] = React.useState<string | null>(null);
	/** True right after a drag ends, so the click that follows it is ignored. */
	const justDragged = React.useRef(false);
	const latest = React.useRef({ selected, onGrab, onDrop, onSpring, here, onPlace });
	latest.current = { selected, onGrab, onDrop, onSpring, here, onPlace };

	const start = React.useCallback((event: React.PointerEvent, entry: DirEntry) => {
		if (event.button !== 0) return;
		const origin = { x: event.clientX, y: event.clientY };
		let active = false;
		let paths: string[] = [];
		let current: string | null = null;
		let pointer = origin;
		let last = { x: origin.x, t: performance.now(), vx: 0 };
		/** Over empty board of the folder the cards are already in: they will be placed by hand. */
		let placing = false;
		let spring: { folder: string; timer: ReturnType<typeof setTimeout> } | null = null;
		const cancelSpring = () => {
			if (spring) clearTimeout(spring.timer);
			spring = null;
		};

		const validTarget = (x: number, y: number): string | null => {
			const under = document.elementFromPoint(x, y);
			const el = under?.closest("[data-drop-path]");
			// Empty board: the folder on screen (useful after a folder sprang open mid-drag).
			const dest = el ? (el.getAttribute("data-drop-path") ?? "") : under?.closest("[data-board-surface]") && latest.current.here ? latest.current.here() : null;
			if (dest === null) return null;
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
				document.body.style.cursor = "grabbing";
			}
			const now = performance.now();
			const vx = ((e.clientX - last.x) / Math.max(now - last.t, 1)) * 1000;
			last = { x: e.clientX, t: now, vx: last.vx * 0.6 + vx * 0.4 };
			pointer = { x: e.clientX, y: e.clientY };
			current = validTarget(e.clientX, e.clientY);
			const here = latest.current.here?.();
			placing =
				current === null &&
				here !== undefined &&
				Boolean(document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-board-surface]")) &&
				paths.every((p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") === here);
			setTarget(current);
			// A folder card held under the pointer for a moment opens.
			const card = current !== null && document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-clip][data-drop-path]");
			if (card && current !== null) {
				if (spring?.folder !== current) {
					cancelSpring();
					const folder = current;
					spring = { folder, timer: setTimeout(() => (latest.current.onSpring?.(folder), (spring = null)), 900) };
				}
			} else cancelSpring();
			setDrag({ paths, label: paths.length === 1 ? entry.name : `${paths.length} items`, x: e.clientX, y: e.clientY, placing, dx: e.clientX - origin.x, dy: e.clientY - origin.y, vx: last.vx });
		};
		const finish = (commit: boolean) => {
			cancelSpring();
			document.body.style.cursor = "";
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("keydown", onKey, true);
			if (active) {
				justDragged.current = true;
				setTimeout(() => (justDragged.current = false), 0);
				if (commit && current !== null) latest.current.onDrop(paths, current);
				else if (commit && placing) latest.current.onPlace?.(paths, { x: pointer.x - origin.x, y: pointer.y - origin.y });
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
