import * as React from "react";
import type { DirEntry } from "../../../shared/files";
import { type Density, GEOMETRY } from "@/lib/board-view";
import { span } from "./clipping";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Rough height of each kind of card, so columns stay balanced before pictures have loaded. */
const ESTIMATE: Record<DirEntry["kind"], number> = { folder: 110, image: 220, audio: 114, video: 290, pdf: 270, text: 156, archive: 104, other: 106, html: 220 };
const estimate = (kind: DirEntry["kind"], density: Density) => ESTIMATE[kind] * (density === "large" ? 1 : density === "medium" ? 0.72 : 0.5);

/**
 * How many columns to lay out: roughly square for the number of entries, but no more than
 * fit the panel's empty side at about full zoom (so cards stop short of Vulcan), between 2 and 6.
 */
export function columnCount(entries: number, viewportWidth: number, density: Density = "large"): number {
	const g = GEOMETRY[density];
	// Smaller cards, more columns for the same count.
	const bySquare = Math.ceil((Math.sqrt(entries) * 1.15 * 232) / g.column);
	const usable = viewportWidth * 0.66;
	const byWidth = viewportWidth > 0 ? Math.floor((usable - 96 + g.gap) / (g.column + g.gap)) : bySquare;
	return clamp(Math.min(bySquare, byWidth), 2, g.maxColumns);
}

export function boardWidth(cols: number, density: Density = "large"): number {
	const g = GEOMETRY[density];
	return cols * g.column + (cols - 1) * g.gap;
}

/**
 * Masonry: each entry goes to the shortest column (a wide card to the lowest pair of columns).
 * `placed` remembers each entry's column across renders, so cards already on the board keep their
 * place and a new file drops in on top of its column without shoving the rest around. The first
 * arrangement of a folder reads in order, top to bottom.
 */
export function distribute(entries: DirEntry[], cols: number, placed: Map<string, number>, density: Density = "large"): DirEntry[][] {
	const spacing = GEOMETRY[density].spacing;
	const first = placed.size === 0;
	const columns: DirEntry[][] = Array.from({ length: cols }, () => []);
	const heights = new Array<number>(cols).fill(0);
	const wide = (e: DirEntry) => span(e.kind) === 2 && cols > 1;
	const add = (e: DirEntry, col: number) => {
		const cells = wide(e) ? [col, col + 1] : [col];
		const top = Math.max(...cells.map((c) => heights[c]!));
		for (const c of cells) heights[c] = top + estimate(e.kind, density) + spacing;
	};
	const arrivals: DirEntry[] = [];
	for (const entry of entries) {
		const stored = placed.get(entry.path);
		if (stored === undefined || stored >= cols) {
			arrivals.push(entry);
			continue;
		}
		const col = wide(entry) ? Math.min(stored, cols - 2) : stored;
		columns[col]!.push(entry);
		add(entry, col);
	}
	for (const entry of arrivals) {
		const top = (c: number) => (wide(entry) ? Math.max(heights[c]!, heights[c + 1]!) : heights[c]!);
		let target = 0;
		const last = wide(entry) ? cols - 2 : cols - 1;
		for (let c = 1; c <= last; c++) if (top(c) < top(target)) target = c;
		placed.set(entry.path, target);
		if (first) columns[target]!.push(entry);
		else columns[target]!.unshift(entry);
		add(entry, target);
	}
	return columns;
}

/**
 * The masonry as one measured layout: every card is absolutely positioned from its column and its
 * measured height, so a wide card can span two columns and cards that change place glide there
 * (the same card, not one torn down in one column and rebuilt in another).
 */
export function MasonryLayout({
	columns,
	cols,
	density = "large",
	pinned,
	raised,
	render,
}: {
	columns: DirEntry[][];
	cols: number;
	density?: Density;
	/** Cards placed by hand: they leave the flow, and the others close up behind them. */
	pinned?: ReadonlyMap<string, { x: number; y: number }>;
	/** Cards being carried: drawn above the others. */
	raised?: ReadonlySet<string>;
	render: (entry: DirEntry) => React.ReactNode;
}) {
	const g = GEOMETRY[density];
	const heights = React.useRef(new Map<string, number>());
	const [, remeasured] = React.useReducer((n: number) => n + 1, 0);
	const observer = React.useMemo(
		() =>
			typeof ResizeObserver === "undefined"
				? null
				: new ResizeObserver((items) => {
						let changed = false;
						for (const item of items) {
							const path = (item.target as HTMLElement).dataset.slot!;
							const h = Math.round(item.borderBoxSize?.[0]?.blockSize ?? item.target.getBoundingClientRect().height);
							if (heights.current.get(path) !== h) {
								heights.current.set(path, h);
								changed = true;
							}
						}
						if (changed) remeasured();
					}),
		[],
	);
	React.useEffect(() => () => observer?.disconnect(), [observer]);

	// Board order with each card's column; rows interleave so a wide card follows the cards above it.
	const order = columns
		.flatMap((column, col) => column.map((entry, row) => ({ entry, col, row })))
		.sort((a, b) => a.row - b.row || a.col - b.col);

	const tops: number[] = Array.from({ length: cols }, (_, c) => (c % 2 ? g.oddOffset : 0));
	const started = new Array<boolean>(cols).fill(false);
	const frames = order.map(({ entry, col }) => {
		const hand = pinned?.get(entry.path);
		if (hand) return { entry, x: hand.x, y: hand.y };
		const wide = span(entry.kind) === 2 && cols > 1;
		const c = Math.min(col, cols - (wide ? 2 : 1));
		const cells = wide ? [c, c + 1] : [c];
		let top = Math.max(...cells.map((i) => tops[i]!));
		if (cells.some((i) => started[i])) top += g.spacing;
		const h = heights.current.get(entry.path) ?? estimate(entry.kind, density);
		for (const i of cells) {
			tops[i] = top + h;
			started[i] = true;
		}
		return { entry, x: c * (g.column + g.gap), y: top };
	});
	// At least the columns; wider and taller when a card was placed further out.
	const far = frames.filter((f) => pinned?.has(f.entry.path));
	const height = Math.max(0, ...tops, ...far.map((f) => f.y + (heights.current.get(f.entry.path) ?? estimate(f.entry.kind, density))));
	const width = Math.max(boardWidth(cols, density), ...far.map((f) => f.x + 2 * g.column + g.gap));

	return (
		<div className="masonry relative" style={{ width, height }}>
			{frames.map(({ entry, x, y }) => (
				<div
					key={entry.path}
					data-slot={entry.path}
					ref={(el) => {
						if (!el || !observer) return;
						observer.observe(el);
						return () => observer.unobserve(el);
					}}
					className="masonry-item absolute top-0 left-0"
					style={{ transform: `translate(${x}px, ${y}px)`, zIndex: raised?.has(entry.path) ? 5 : undefined }}
				>
					{render(entry)}
				</div>
			))}
		</div>
	);
}
