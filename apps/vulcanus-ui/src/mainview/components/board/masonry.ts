import type { DirEntry } from "../../../shared/files";
import { COL_WIDTH } from "./clipping";

/** Horizontal space between columns, in board pixels. */
export const GAP = 34;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Rough height of each kind of clipping, so columns stay balanced before images have loaded. */
const ESTIMATE: Record<DirEntry["kind"], number> = { folder: 110, image: 220, audio: 114, video: 176, pdf: 270, text: 156, archive: 104, other: 106, html: 260 };
const CLIP_MARGIN = 36;

/**
 * How many columns to lay out: roughly square for the number of entries, but no more than
 * fit the panel at about full zoom (so text stays readable), between 2 and 6.
 */
export function columnCount(entries: number, viewportWidth: number): number {
	const bySquare = Math.ceil(Math.sqrt(entries) * 1.15);
	const byWidth = viewportWidth > 0 ? Math.floor((viewportWidth - 96 + GAP) / (COL_WIDTH + GAP)) : bySquare;
	return clamp(Math.min(bySquare, byWidth), 2, 6);
}

export function boardWidth(cols: number): number {
	return cols * COL_WIDTH + (cols - 1) * GAP;
}

/**
 * Masonry: each entry goes to the currently shortest column, left to right, so the newest
 * (first in order) lands top-left. Explicit columns instead of CSS multicol, which drops
 * items into a single column when they contain absolutely positioned children.
 *
 * `placed` remembers each entry's column across renders, so clippings already on the board
 * keep their place and a new file drops in without shoving the rest around.
 */
export function distribute(entries: DirEntry[], cols: number, placed: Map<string, number>): DirEntry[][] {
	const columns: DirEntry[][] = Array.from({ length: cols }, () => []);
	const heights = new Array<number>(cols).fill(0);
	const arrivals: DirEntry[] = [];
	for (const entry of entries) {
		const col = placed.get(entry.path);
		if (col === undefined || col >= cols) {
			arrivals.push(entry);
			continue;
		}
		columns[col]!.push(entry);
		heights[col]! += ESTIMATE[entry.kind] + CLIP_MARGIN;
	}
	for (const entry of arrivals) {
		let target = 0;
		for (let i = 1; i < cols; i++) if (heights[i]! < heights[target]!) target = i;
		placed.set(entry.path, target);
		// New arrivals go on top of their column.
		columns[target]!.unshift(entry);
		heights[target]! += ESTIMATE[entry.kind] + CLIP_MARGIN;
	}
	return columns;
}
