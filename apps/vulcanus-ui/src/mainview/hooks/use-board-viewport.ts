import * as React from "react";

/** Board offset (`x`, `y`, in screen pixels) and zoom (`z`). */
export interface View {
	x: number;
	y: number;
	z: number;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Pan and zoom for the board. The board is fitted to the panel once per folder, and keeps
 * following resizes and new files until the person pans or zooms; from then on their view
 * is left alone until they ask to fit again.
 *
 * `folderKey` identifies the folder on screen; `ready` is true once its listing is laid out.
 * `onBackgroundClick` fires for a click (not a drag) on empty board.
 */
export function useBoardViewport({ folderKey, ready, onBackgroundClick }: { folderKey: string; ready: boolean; onBackgroundClick: () => void }) {
	const viewport = React.useRef<HTMLDivElement>(null);
	const content = React.useRef<HTMLDivElement>(null);
	const [view, setView] = React.useState<View>({ x: 48, y: 150, z: 1 });
	const [width, setWidth] = React.useState(0);
	const fittedFor = React.useRef<string | null>(null);
	const userMoved = React.useRef(false);

	const fit = React.useCallback(() => {
		const vp = viewport.current;
		const ct = content.current;
		if (!vp || !ct || vp.clientWidth === 0) return; // hidden (narrow layout) or not laid out yet
		// Fit the width; shrink for height only down to 70%, beyond that the board scrolls.
		// The board sits on the empty side of the studio photograph (Vulcan stands on the right), so it
		// is fitted into about two thirds of the panel and aligned left under the folder's title.
		const z = clamp(Math.min(1, (vp.clientWidth * 0.66 - 56) / ct.offsetWidth, Math.max(0.7, (vp.clientHeight - 200) / ct.offsetHeight)), MIN_ZOOM, 1);
		userMoved.current = false;
		setView({ z, x: 28, y: 150 });
	}, []);

	/** Refits after a layout change, unless the person has taken over the view. */
	const followLayout = React.useCallback(() => {
		if (!userMoved.current && fittedFor.current === folderKey) fit();
	}, [folderKey, fit]);

	// Fit once per folder, as soon as its first listing is laid out.
	React.useLayoutEffect(() => {
		if (!ready || fittedFor.current === folderKey) return;
		fittedFor.current = folderKey;
		fit();
	}, [ready, folderKey, fit]);

	// The window (or the narrow-layout toggle) resized the panel.
	React.useEffect(() => {
		const vp = viewport.current;
		if (!vp) return;
		const observer = new ResizeObserver(() => {
			setWidth(vp.clientWidth);
			if (!userMoved.current && fittedFor.current !== null) fit();
		});
		observer.observe(vp);
		return () => observer.disconnect();
	}, [fit]);

	// Board content can depend on the panel width (a wide embedded page spans it), so refit once
	// the new width has been laid out — the observer above still sees the previous content size.
	React.useEffect(() => {
		if (width > 0 && !userMoved.current && fittedFor.current !== null) fit();
	}, [width, fit]);

	/** Zooms by `factor` around a point of the panel (its centre by default). */
	const zoomAt = React.useCallback((factor: number, cx?: number, cy?: number) => {
		const vp = viewport.current;
		if (!vp) return;
		userMoved.current = true;
		const px = cx ?? vp.clientWidth / 2;
		const py = cy ?? vp.clientHeight / 2;
		setView((v) => {
			const z = clamp(v.z * factor, MIN_ZOOM, MAX_ZOOM);
			const k = z / v.z;
			return { z, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
		});
	}, []);

	// Wheel pans; ctrl/cmd + wheel (and trackpad pinch) zooms around the pointer. Needs a non-passive listener.
	React.useEffect(() => {
		const vp = viewport.current;
		if (!vp) return;
		const onWheel = (e: WheelEvent) => {
			if ((e.target as HTMLElement).closest("[data-no-pan]")) return;
			e.preventDefault();
			if (e.ctrlKey || e.metaKey) {
				const rect = vp.getBoundingClientRect();
				zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX - rect.left, e.clientY - rect.top);
			} else {
				userMoved.current = true;
				setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
			}
		};
		vp.addEventListener("wheel", onWheel, { passive: false });
		return () => vp.removeEventListener("wheel", onWheel);
	}, [zoomAt]);

	// Dragging empty board pans it.
	const drag = React.useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
	const [panning, setPanning] = React.useState(false);
	const endDrag = () => {
		if (drag.current && !drag.current.moved) onBackgroundClick();
		drag.current = null;
		setPanning(false);
	};
	const panHandlers = {
		onPointerDown: (e: React.PointerEvent) => {
			if (e.button !== 0 || (e.target as HTMLElement).closest("[data-clip],[data-no-pan]")) return;
			e.currentTarget.parentElement?.focus({ preventScroll: true }); // so shortcuts work after clicking the board
			drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
			setPanning(true);
			e.currentTarget.setPointerCapture(e.pointerId);
		},
		onPointerMove: (e: React.PointerEvent) => {
			const d = drag.current;
			if (!d) return;
			if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
			if (!d.moved) {
				d.moved = true;
				userMoved.current = true;
			}
			setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }));
		},
		onPointerUp: endDrag,
		onPointerCancel: endDrag,
	};

	return {
		viewport,
		content,
		view,
		/** Panel width, for choosing the column count. */
		width,
		panning,
		/** The person has panned or zoomed since the last fit. */
		userMoved: userMoved.current,
		fit,
		followLayout,
		zoomAt,
		panHandlers,
	};
}
