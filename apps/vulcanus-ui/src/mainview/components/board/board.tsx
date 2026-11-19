import * as React from "react";
import { ArrowDownUpIcon, FolderOpenIcon, FolderSearchIcon, Grid2X2Icon, Grid3X3Icon, LayoutGridIcon, MaximizeIcon, MinusIcon, PlusIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import type { DirEntry } from "../../../shared/files";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { DENSITIES, type Density, type Point, SORTS, type Sort, useBoardView, useHandPlacement } from "@/lib/board-view";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useBoardActions } from "@/hooks/use-board-actions";
import { useBoardViewport } from "@/hooks/use-board-viewport";
import type { DirectoryState } from "@/hooks/use-directory";
import { useDragMove } from "@/hooks/use-drag-move";
import { useFileOps } from "@/hooks/use-file-ops";
import { useSelection } from "@/hooks/use-selection";
import { useToasts } from "@/hooks/use-toasts";
import { arrange } from "@/lib/files";
import { climbingOut, divingInto, exitCards, playFolderChange } from "@/lib/board-motion";
import { api } from "@/lib/rpc";
import { cn } from "@/lib/utils";
import { BoardMenuContent } from "./board-menu";
import { Clipping, DensityContext, folderTones } from "./clipping";
import { boardWidth, columnCount, distribute, MasonryLayout } from "./masonry";
import { NameDialog } from "./name-dialog";
import { Toasts } from "./toasts";
import { Viewer } from "./viewer";

const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

function folderName(path: string): string {
	return path.replace(/\/+$/, "").split("/").pop() || path;
}

/** The clipping nearest to the selected one in an arrow key's direction, as on a grid. */
function nextClipping(container: HTMLElement | null, selected: ReadonlySet<string>, key: string): HTMLElement | null {
	const slots = [...(container?.querySelectorAll<HTMLElement>("[data-clip]") ?? [])];
	if (slots.length === 0) return null;
	const center = (el: Element) => {
		const r = el.getBoundingClientRect();
		return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
	};
	const from = slots.find((el) => selected.has(el.dataset.path ?? "")) ?? slots[0]!;
	const c = center(from);
	let best: { el: HTMLElement; score: number } | null = null;
	for (const el of slots) {
		if (el === from) continue;
		const p = center(el);
		const dx = p.x - c.x;
		const dy = p.y - c.y;
		const ahead = key === "ArrowRight" ? dx : key === "ArrowLeft" ? -dx : key === "ArrowDown" ? dy : -dy;
		if (ahead < 8) continue;
		const across = key === "ArrowRight" || key === "ArrowLeft" ? Math.abs(dy) : Math.abs(dx);
		const score = ahead + across * 2.5;
		if (!best || score < best.score) best = { el, score };
	}
	return best?.el ?? (selected.size === 0 ? from : null);
}

/**
 * The working folder as a pannable board of clippings, with explorer behaviour: selection,
 * clipboard, context menu, keyboard shortcuts, drag-to-move and a viewer for files.
 */
/** Lets the chat take a file out of the board's selection (a chip's remove button). */
export interface BoardSelectionHandle {
	deselect: (path: string) => void;
}

export function Board({
	dir,
	cwd,
	busy,
	onPickFolder,
	onSelectionChange,
	selectionHandle,
}: {
	dir: DirectoryState;
	cwd: string | null;
	busy: boolean;
	onPickFolder: () => void;
	/** The selected files in board order, attached as context to the next message. */
	onSelectionChange?: (paths: string[]) => void;
	selectionHandle?: React.RefObject<BoardSelectionHandle | null>;
}) {
	const { listing, fresh, base, path } = dir;
	const folderKey = `${cwd}:${path}`;
	const view = useBoardView();
	const hand = useHandPlacement(folderKey);
	const entries = React.useMemo(() => (listing ? arrange(listing.entries, fresh, view.sort) : []), [listing, fresh, view.sort]);
	const tones = React.useMemo(() => folderTones(entries.filter((e) => e.kind === "folder").map((e) => e.name)), [entries]);
	const [viewing, setViewing] = React.useState<DirEntry | null>(null);

	const toaster = useToasts();
	const rawOps = useFileOps(dir, toaster);
	// Every change has a visible path: moved cards fly into their folder, trashed ones fall.
	const ops = React.useMemo(
		() => ({
			...rawOps,
			move: async (paths: string[], dest: string) => {
				const onBoard = dest !== path && entries.some((e) => e.path === dest && e.kind === "folder");
				// The exit plays first, so the path is always seen however fast the move is.
				const exit = exitCards(paths, onBoard ? { into: dest } : "away");
				await exit.finished;
				const result = await rawOps.move(paths, dest);
				if (!result) exit.undo();
				return result;
			},
			trash: async (paths: string[]) => {
				const exit = exitCards(paths, "trash");
				await exit.finished;
				const result = await rawOps.trash(paths);
				if (!result) exit.undo();
				return result;
			},
		}),
		[rawOps, entries, path],
	);
	const selection = useSelection(entries, folderKey);
	// Drag-select: every card the box touches, on top of the selection it started from (Shift/Ctrl/⌘).
	const marqueeBase = React.useRef<ReadonlySet<string> | null>(null);
	const onMarquee = (box: { x: number; y: number; w: number; h: number }, additive: boolean) => {
		if (!marqueeBase.current) marqueeBase.current = additive ? new Set(selection.selected) : new Set();
		const touched = [...document.querySelectorAll<HTMLElement>("[data-clip]")]
			.filter((el) => {
				const r = el.getBoundingClientRect();
				return r.right > box.x && r.left < box.x + box.w && r.bottom > box.y && r.top < box.y + box.h;
			})
			.map((el) => el.dataset.path!);
		selection.set([...new Set([...marqueeBase.current, ...touched])]);
	};
	const camera = useBoardViewport({ folderKey, ready: Boolean(listing && listing.path === path), onBackgroundClick: selection.clear, onMarquee });
	// The chat attaches the selection to the next message.
	React.useEffect(() => {
		onSelectionChange?.(entries.filter((e) => selection.selected.has(e.path)).map((e) => e.path));
	}, [entries, selection.selected, onSelectionChange]);
	if (selectionHandle) selectionHandle.current = { deselect: (p) => selection.set([...selection.selected].filter((x) => x !== p)) };
	React.useEffect(() => {
		if (!camera.marquee) marqueeBase.current = null;
	}, [camera.marquee]);

	const open = (entry: DirEntry) => {
		dir.acknowledge(entry.path);
		if (entry.kind === "folder") {
			divingInto(entry.path, camera.content.current, camera.view.z);
			dir.enter(entry.path);
		} else setViewing(entry);
	};
	const enter = (target: string) => {
		if (target === path) return;
		if (target.startsWith(path ? `${path}/` : "")) divingInto(target, camera.content.current, camera.view.z);
		else climbingOut();
		dir.enter(target);
	};
	// The new folder's board grows out of the card it was opened from (or settles back out).
	const shownFolder = React.useRef(folderKey);
	React.useLayoutEffect(() => {
		if (!listing || listing.path !== path || shownFolder.current === folderKey) return;
		shownFolder.current = folderKey;
		playFolderChange(camera.content.current);
	}, [listing, path, folderKey, camera.content]);
	const { actions, selected, clipboard, dialog, closeDialog } = useBoardActions({ dir, cwd, entries, selection, ops, toaster, open });

	// Cards dropped onto a folder stay drawn where they were let go until they fly in.
	const [parked, setParked] = React.useState<{ paths: string[]; dx: number; dy: number } | null>(null);
	const dragMove = useDragMove({
		selected: selection.selected,
		onGrab: (entry) => selection.set([entry.path]),
		onDrop: (paths, dest) => {
			const last = dragMoveRef.current?.drag;
			if (last) setParked({ paths, dx: last.dx, dy: last.dy });
			void ops.move(paths, dest).finally(() => setParked(null));
		},
		onSpring: (folder) => open(entries.find((e) => e.path === folder) ?? ({ path: folder, kind: "folder" } as DirEntry)),
		here: () => path,
		// Dropped on empty board: the grabbed card is centred under the pointer, the others keep
		// their places relative to it. Purely visual.
		// Dropped on empty board: the cards stay exactly where they were carried to. Purely visual.
		onPlace: (paths, delta) => {
			const board = camera.content.current?.querySelector<HTMLElement>(".masonry");
			if (!board) return;
			const z = camera.view.z;
			const origin = board.getBoundingClientRect();
			const origins = new Map<string, Point>();
			for (const p of paths) {
				const item = board.querySelector<HTMLElement>(`[data-slot="${CSS.escape(p)}"]`);
				if (!item) continue;
				const r = item.getBoundingClientRect();
				origins.set(p, { x: (r.left - origin.left + delta.x) / z, y: (r.top - origin.top + delta.y) / z });
			}
			// The cards land where they are drawn: no glide from the old place.
			board.classList.add("masonry-still");
			hand.place(origins);
			requestAnimationFrame(() => requestAnimationFrame(() => board.classList.remove("masonry-still")));
		},
	});
	const dragMoveRef = React.useRef(dragMove);
	dragMoveRef.current = dragMove;
	/** Where carried (or parked) cards are drawn: board pixels from rest, swaying with the drag's speed. */
	const carryOf = (p: string): { x: number; y: number; sway: number } | undefined => {
		const z = camera.view.z;
		const d = dragMove.drag;
		if (d && d.paths.includes(p)) return { x: d.dx / z, y: d.dy / z, sway: Math.max(-5, Math.min(5, d.vx / 260)) };
		if (parked && parked.paths.includes(p)) return { x: parked.dx / z, y: parked.dy / z, sway: 0 };
		return undefined;
	};
	const carried = new Set([...(dragMove.drag?.paths ?? []), ...(parked?.paths ?? [])]);

	// Columns follow the panel width; each clipping keeps its column while the count holds.
	const cols = columnCount(entries.length, camera.width, view.density);
	const contentWidth = boardWidth(cols, view.density);
	// "As it happens", each card keeps its column while the folder, size and column count hold;
	// strict orders are laid out fresh every time, so the order always holds.
	const placed = React.useRef(new Map<string, number>());
	const placedKey = React.useRef("");
	const layoutKey = `${folderKey}:${cols}:${view.density}:${view.sort}`;
	if (placedKey.current !== layoutKey || view.sort !== "live") {
		placedKey.current = layoutKey;
		placed.current = new Map();
	}
	// New files can add a column; keep the whole board in view unless the person has taken over.
	React.useLayoutEffect(camera.followLayout, [cols, entries.length, camera.followLayout]);
	// Placements of files that are gone are forgotten.
	React.useEffect(() => {
		if (listing && listing.path === path) hand.prune(new Set(listing.entries.map((e) => e.path)));
	}, [listing, path, hand]);
	// A new size or order tidies the board up and shows all of it once the cards have moved.
	const firstView = React.useRef(true);
	React.useEffect(() => {
		if (firstView.current) return void (firstView.current = false);
		hand.tidyUp();
		const timer = setTimeout(camera.fit, 450);
		return () => clearTimeout(timer);
	}, [view.density, view.sort, camera.fit]);

	// Leaving a folder closes what was open in it.
	React.useEffect(() => setViewing(null), [path, cwd]);
	// A file that vanishes can't stay open.
	React.useEffect(() => {
		if (viewing && listing && !listing.entries.some((e) => e.path === viewing.path)) setViewing(null);
	}, [listing, viewing]);

	const onKeyDown = (e: React.KeyboardEvent) => {
		if ((e.target as HTMLElement).closest("input,textarea") || dialog || viewing) return;
		const mod = e.ctrlKey || e.metaKey;
		const key = e.key.toLowerCase();
		const act = (fn: () => void) => (e.preventDefault(), fn());
		const only = selected.length === 1 ? selected[0] : undefined;
		const size = DENSITIES.find((d) => d.key === e.key);
		if (mod && size) act(() => view.setDensity(size.id));
		else if (mod && key === "a") act(selection.selectAll);
		else if (mod && key === "c") act(actions.copy);
		else if (mod && key === "x") act(actions.cut);
		else if (mod && key === "v") act(() => actions.paste(path));
		else if (e.key === "Delete") act(actions.trash);
		else if (e.key === "F2" && only) act(() => actions.rename(only));
		else if (e.key === "Enter" && only) act(() => open(only));
		else if (e.key === "Escape") selection.clear();
		else if (e.key.startsWith("Arrow") && !e.altKey)
			act(() => {
				const next = nextClipping(camera.viewport.current, selection.selected, e.key);
				if (!next) return;
				selection.set([next.dataset.path!]);
				next.querySelector("button")?.focus({ preventScroll: true });
			});
		else if ((e.key === "Backspace" || (e.altKey && e.key === "ArrowLeft")) && path) act(() => enter(parentOf(path)));
		else if (!mod && (e.key === "+" || e.key === "=")) camera.zoomAt(1.2);
		else if (!mod && e.key === "-") camera.zoomAt(1 / 1.2);
		else if (!mod && e.key === "0") camera.fit();
	};

	/** Right-click: act on the clipping under the pointer (selecting it first, as an explorer does). */
	const [menuTarget, setMenuTarget] = React.useState<DirEntry | null>(null);
	const onContextMenu = (e: React.MouseEvent) => {
		const slot = (e.target as HTMLElement).closest("[data-clip]");
		const entry = slot ? entries.find((x) => x.path === slot.getAttribute("data-path")) : undefined;
		if (entry && !selection.selected.has(entry.path)) selection.set([entry.path]);
		else if (!entry) selection.clear();
		setMenuTarget(entry ?? null);
	};

	const crumbs = path ? path.split("/") : [];
	const title = crumbs.length ? crumbs[crumbs.length - 1]! : cwd ? folderName(cwd) : "Vulcanus";
	const viewable = entries.filter((e) => e.kind !== "folder");

	return (
		<div className="relative h-full min-w-0 overflow-hidden outline-none" tabIndex={-1} onKeyDown={onKeyDown}>
			<ContextMenu>
			{/* Pannable surface with a grid that moves and scales with the content. */}
			<ContextMenuTrigger asChild disabled={!cwd}>
			<div
				ref={camera.viewport}
				onContextMenu={onContextMenu}
				{...camera.panHandlers}
				data-board-surface
				className={cn("absolute inset-0 touch-none", camera.panning && "cursor-grabbing")}
			>
				<div ref={camera.content} className="absolute top-0 left-0 origin-top-left" style={{ width: contentWidth, transform: `translate(${camera.view.x}px, ${camera.view.y}px) scale(${camera.view.z})` }}>
					{base && cwd && listing && entries.length > 0 && (
						<DensityContext.Provider value={view.density}>
						<MasonryLayout
							cols={cols}
							columns={distribute(entries, cols, placed.current, view.density)}
							density={view.density}
							pinned={hand.positions}
							raised={carried}
							render={(entry) => (
								<Clipping
									entry={entry}
									base={base}
									fresh={fresh.has(entry.path)}
									writing={dir.writing?.has(entry.path)}
									selected={selection.selected.has(entry.path)}
									cut={clipboard?.mode === "cut" && clipboard.paths.includes(entry.path)}
									dropActive={dragMove.target === entry.path}
									tone={tones.get(entry.name)}
									carry={carryOf(entry.path)}
									onSelect={(e, ev) => selection.click(e, { ctrl: ev.ctrlKey || ev.metaKey, shift: ev.shiftKey })}
									onOpen={open}
									onPointerDown={dragMove.start}
									swallowClick={() => dragMove.justDragged.current}
								/>
							)}
						/>
						</DensityContext.Provider>
					)}
				</div>
			</div>

			</ContextMenuTrigger>
			<BoardMenuContent target={menuTarget} selection={selected} hasClipboard={clipboard !== null} folders={entries.filter((e) => e.kind === "folder")} path={path} actions={actions} />
			</ContextMenu>

			{camera.marquee && (
				<div
					aria-hidden
					className="pointer-events-none fixed z-20 rounded-[4px] border border-tint/80 bg-tint/12"
					style={{ left: camera.marquee.x, top: camera.marquee.y, width: camera.marquee.w, height: camera.marquee.h }}
				/>
			)}

			<BoardHeader path={path} cwd={cwd} title={title} busy={busy} dropTarget={dragMove.target} onEnter={enter} />

			<div data-no-pan className="glass absolute top-4 right-4 z-10 flex items-center gap-0.5 rounded-full px-1.5 py-1">
				<Tip label="Refresh">
					<Button variant="ghost" size="icon-sm" onClick={() => void dir.refresh()} aria-label="Refresh folder" disabled={!cwd}>
						<RefreshCwIcon className={cn(dir.loading && "animate-spin")} />
					</Button>
				</Tip>
				<ArrangeControls sort={view.sort} density={view.density} onSort={view.setSort} onDensity={view.setDensity} canTidy={hand.positions.size > 0} onTidy={hand.tidyUp} />
				<span aria-hidden className="mx-0.5 h-5 w-px bg-border" />
				<Tip label="Zoom out (-)">
					<Button variant="ghost" size="icon-sm" onClick={() => camera.zoomAt(1 / 1.2)} aria-label="Zoom out">
						<MinusIcon />
					</Button>
				</Tip>
				<span className="w-10 text-center font-mono text-[11px] text-muted-foreground">{Math.round(camera.view.z * 100)}%</span>
				<Tip label="Zoom in (+)">
					<Button variant="ghost" size="icon-sm" onClick={() => camera.zoomAt(1.2)} aria-label="Zoom in">
						<PlusIcon />
					</Button>
				</Tip>
				<Tip label="Fit to window (0)">
					<Button variant="ghost" size="icon-sm" onClick={camera.fit} aria-label="Fit board to window">
						<MaximizeIcon />
					</Button>
				</Tip>
				<span aria-hidden className="mx-0.5 h-5 w-px bg-border" />
				<Tip label={cwd ?? "Choose the folder the agent works in"}>
					<Button variant="ghost" size="sm" onClick={onPickFolder}>
						<FolderSearchIcon /> {cwd ? "Change folder" : "Choose folder"}
					</Button>
				</Tip>
				{cwd && (
					<Tip label="Open this folder in your file manager">
						<Button variant="ghost" size="icon-sm" onClick={() => void api.openPath({ path })} aria-label="Open folder with system app">
							<FolderOpenIcon />
						</Button>
					</Tip>
				)}
			</div>

			{fresh.size > 0 && camera.userMoved && !viewing && (
				<Button data-no-pan size="sm" onClick={camera.fit} className="absolute bottom-5 left-1/2 z-10 -translate-x-1/2 bg-ember text-ember-foreground shadow-md hover:bg-ember/90">
					{fresh.size} new {fresh.size === 1 ? "file" : "files"} · show
				</Button>
			)}

			<BoardState dir={dir} cwd={cwd} onPickFolder={onPickFolder} empty={entries.length === 0} />

			<Toasts toaster={toaster} />
			<NameDialog spec={dialog} onClose={closeDialog} />
			{dragMove.drag && <DragGhost drag={dragMove.drag} target={dragMove.target} cwd={cwd} />}

			{viewing && base && (
				<Viewer entry={viewing} base={base} siblings={viewable} onClose={() => setViewing(null)} onStep={(e) => (dir.acknowledge(e.path), setViewing(e))} />
			)}
		</div>
	);
}

const DENSITY_ICONS: Record<Density, typeof Grid2X2Icon> = { large: Grid2X2Icon, medium: Grid3X3Icon, small: LayoutGridIcon };

/** The order menu and the three card sizes (Ctrl/⌘ 1, 2, 3). */
function ArrangeControls({
	sort,
	density,
	onSort,
	onDensity,
	canTidy,
	onTidy,
}: {
	sort: Sort;
	density: Density;
	onSort: (s: Sort) => void;
	onDensity: (d: Density) => void;
	/** Cards were placed by hand; Tidy Up puts them back in the automatic layout. */
	canTidy: boolean;
	onTidy: () => void;
}) {
	const title = SORTS.find((s) => s.id === sort)!.title;
	return (
		<>
			<DropdownMenu>
				<Tip label={`Order: ${title}`}>
					<DropdownMenuTrigger asChild>
						<Button variant="ghost" size="icon-sm" aria-label={`Order: ${title}`}>
							<ArrowDownUpIcon />
						</Button>
					</DropdownMenuTrigger>
				</Tip>
				<DropdownMenuContent align="end">
					<DropdownMenuItem disabled={!canTidy} onSelect={onTidy}>
						<LayoutGridIcon /> Tidy Up
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuLabel>Order</DropdownMenuLabel>
					<DropdownMenuRadioGroup value={sort} onValueChange={(v) => onSort(v as Sort)}>
						{SORTS.map((s) => (
							<DropdownMenuRadioItem key={s.id} value={s.id}>
								{s.title}
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
			<div role="radiogroup" aria-label="Card size" className="flex items-center rounded-full bg-foreground/5 p-0.5">
				{DENSITIES.map((d) => {
					const Icon = DENSITY_ICONS[d.id];
					return (
						<Tip key={d.id} label={`${d.title} (Ctrl+${d.key})`}>
							<button
								type="button"
								role="radio"
								aria-checked={density === d.id}
								aria-label={d.title}
								onClick={() => onDensity(d.id)}
								className={cn("grid size-7 place-items-center rounded-full text-foreground/70 transition-colors hover:text-foreground [&_svg]:size-3.5", density === d.id && "bg-tint text-[var(--on-tint)] hover:text-[var(--on-tint)]")}
							>
								<Icon />
							</button>
						</Tip>
					);
				})}
			</div>
		</>
	);
}

function Tip({ label, children }: { label: string; children: React.ReactElement }) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>{children}</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}

function BoardHeader({ path, cwd, title, busy, dropTarget, onEnter }: { path: string; cwd: string | null; title: string; busy: boolean; dropTarget: string | null; onEnter: (path: string) => void }) {
	const segments = path ? path.split("/") : [];
	return (
		<div className="pointer-events-none absolute top-5 left-7 z-10 max-w-[60%]">
			{/* The folder's name set large straight on the studio backdrop, its path in mono beneath. */}
			<h2 className="font-display truncate text-[2.9rem] leading-[1.05] tracking-[-0.03em]">{title}</h2>
			<nav aria-label="Folder path" data-no-pan className="pointer-events-auto mt-1.5 flex min-w-0 flex-wrap items-center gap-x-1 font-mono text-[12px] text-foreground/75">
				{cwd && !path ? (
					<span className="truncate" title={cwd}>
						{cwd}
					</span>
				) : cwd ? (
					<>
						<button type="button" data-drop-path="" className={cn("rounded px-1 py-0.5 hover:bg-foreground/10", dropTarget === "" && "bg-tint/20 ring-2 ring-tint")} onClick={() => onEnter("")}>
							{folderName(cwd)}
						</button>
						{segments.map((seg, i) => {
							const target = segments.slice(0, i + 1).join("/");
							const last = i === segments.length - 1;
							return (
								<React.Fragment key={target}>
									<span aria-hidden className="opacity-60">/</span>
									<button type="button" data-drop-path={target} className={cn("rounded px-1 py-0.5 hover:bg-foreground/10", last && "font-semibold text-foreground", dropTarget === target && "bg-tint/20 ring-2 ring-tint")} onClick={() => onEnter(target)} aria-current={last ? "page" : undefined}>
										{seg}
									</button>
								</React.Fragment>
							);
						})}
					</>
				) : (
					<span>no folder chosen</span>
				)}
				{busy && (
					<span className="ml-2 inline-flex items-center gap-1.5" role="status">
						<span aria-hidden className="size-1.5 animate-pulse rounded-full bg-ember" />
						agent working
					</span>
				)}
			</nav>
		</div>
	);
}

/** What the board says when there is nothing to show: no folder, loading, failure, or an empty folder. */
function BoardState({ dir, cwd, onPickFolder, empty }: { dir: DirectoryState; cwd: string | null; onPickFolder: () => void; empty: boolean }) {
	let body: React.ReactNode = null;

	if (!cwd) {
		body = (
			<>
				<p className="font-display text-[1.75rem] leading-tight">Pick a folder to work in</p>
				<p className="text-sm text-muted-foreground">Everything inside it appears here, and updates while the agent works.</p>
				<Button onClick={onPickFolder}>
					<FolderSearchIcon /> Choose folder
				</Button>
			</>
		);
	} else if (dir.error) {
		body = (
			<>
				<TriangleAlertIcon className="size-6 text-destructive" />
				<p className="text-sm">{dir.error}</p>
				<Button variant="secondary" size="sm" onClick={dir.refresh}>
					<RefreshCwIcon /> Try again
				</Button>
			</>
		);
	} else if (dir.loading && !dir.listing) {
		body = <p className="font-mono text-xs text-muted-foreground">Reading folder…</p>;
	} else if (empty && dir.listing) {
		body = (
			<>
				<p className="font-display text-[1.75rem] leading-tight">Nothing here yet</p>
				<p className="text-sm text-muted-foreground">Files the agent creates in this folder will appear on the board.</p>
			</>
		);
	}
	if (!body) return null;

	return (
		<div data-no-pan className="pointer-events-none absolute inset-0 z-[5] grid place-items-center p-8">
			<div className="panel pointer-events-auto flex max-w-sm flex-col items-center gap-3 px-9 py-8 text-center">{body}</div>
		</div>
	);
}

/** Where the carried cards would land, as a small hint under the pointer (the cards themselves move). */
function DragGhost({ drag, target, cwd }: { drag: { label: string; x: number; y: number; placing?: boolean }; target: string | null; cwd: string | null }) {
	const where = target === null ? null : target === "" ? (cwd ? folderName(cwd) : "top folder") : folderName(target);
	const hint = where ? `Move to ${where}` : drag.placing ? "Place here" : null;
	if (!hint) return null;
	return (
		<div className="glass pointer-events-none fixed z-50 rounded-full px-2.5 py-1 font-mono text-[11px] text-foreground" style={{ left: drag.x + 16, top: drag.y + 22 }}>
			{hint}
		</div>
	);
}
