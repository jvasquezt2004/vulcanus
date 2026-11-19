/**
 * The board's motion, after the macOS app: every change has a visible path. Cards leave the way
 * they were sent (fly into a folder, fall into the trash, otherwise fade), and opening a folder dives
 * into its card. All of it is Web Animations on transform and opacity, and honours reduced motion.
 */

const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const card = (path: string) => document.querySelector<HTMLElement>(`[data-clip][data-path="${CSS.escape(path)}"] .clip-card`);

/** The card's place in the masonry: where its stacking order among the other cards is decided. */
const slot = (el: HTMLElement) => el.closest<HTMLElement>(".masonry-item") ?? el;

function center(el: Element) {
	const r = el.getBoundingClientRect();
	return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/**
 * Plays the exit of the cards at `paths`. They hold their last frame until the listing refreshes
 * and removes them; the returned function puts them back (the operation failed).
 */
export function exitCards(paths: string[], how: "trash" | { into: string } | "away"): { undo: () => void; finished: Promise<unknown> } {
	const target = typeof how === "object" ? card(how.into) : null;
	const animations: Animation[] = [];
	for (const path of paths) {
		const el = card(path);
		if (!el) continue;
		if (reduced()) {
			animations.push(el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: "ease-in-out", fill: "forwards" }));
			continue;
		}
		if (how === "trash") {
			// Tips over and falls, beneath the neighbour sliding into its place.
			slot(el).style.zIndex = "-1";
			animations.push(
				el.animate([{ transform: "none", opacity: 1 }, { transform: "translate(18px, 150px) rotate(16deg) scale(0.9)", opacity: 0 }], { duration: 280, easing: "ease-in", fill: "forwards" }),
			);
		} else if (target) {
			// Stays solid and shrinks into the folder's card, above the others.
			const from = center(el);
			const to = center(target);
			slot(el).style.zIndex = "3";
			animations.push(
				el.animate([{ transform: "none" }, { transform: `translate(${to.x - from.x}px, ${to.y - from.y}px) scale(0.05)` }], { duration: 450, easing: "cubic-bezier(0.45, 0, 0.2, 1)", fill: "forwards" }),
			);
		} else {
			animations.push(el.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.94)" }], { duration: 220, easing: "ease-out", fill: "forwards" }));
		}
	}
	// The folder takes the files in with a short squash once they have arrived.
	if (target && !reduced()) {
		target.animate([{ scale: "1" }, { scale: "1", offset: 0.55 }, { scale: "1.07", offset: 0.7 }, { scale: "1" }], { duration: 780, easing: "ease-out" });
	}
	const undo = () => {
		for (const a of animations) a.cancel();
		for (const path of paths) {
			const el = card(path);
			if (el) slot(el).style.zIndex = "";
		}
	};
	return { undo, finished: Promise.all(animations.map((a) => a.finished.catch(() => undefined))) };

}

/** Where the next folder change dives from, in the content's own coordinates (unscaled). */
let anchor: { x: number; y: number } | null = null;
let deeper = true;

/** Remembers the opened folder's card as the point the next board grows out of. */
export function divingInto(path: string, content: HTMLElement | null, zoom: number) {
	const el = card(path);
	deeper = true;
	if (!el || !content) return void (anchor = null);
	const c = center(el);
	const r = content.getBoundingClientRect();
	anchor = { x: (c.x - r.left) / zoom, y: (c.y - r.top) / zoom };
}

export function climbingOut() {
	deeper = false;
	anchor = null;
}

/** Plays the folder change on the board's content: the new folder grows in from (or settles onto) the card. */
export function playFolderChange(content: HTMLElement | null) {
	if (!content) return;
	if (reduced()) {
		content.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-in-out" });
		return;
	}
	const origin = anchor ? `${anchor.x}px ${anchor.y}px` : "top left";
	const from = deeper ? 0.3 : 1.7;
	// The content element also carries the camera's transform, so the dive runs on its child.
	const board = content.firstElementChild as HTMLElement | null;
	if (!board) return;
	board.style.transformOrigin = origin;
	board.animate([{ transform: `scale(${from})`, opacity: 0 }, { transform: "scale(1)", opacity: 1 }], { duration: 500, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" });
	anchor = null;
	deeper = true;
}
