import * as React from "react";
import { FolderOpenIcon, FolderSearchIcon, MaximizeIcon, MinusIcon, PlusIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import type { DirEntry } from "../../../shared/files";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useBoardActions } from "@/hooks/use-board-actions";
import { useBoardViewport } from "@/hooks/use-board-viewport";
import type { DirectoryState } from "@/hooks/use-directory";
import { useDragMove } from "@/hooks/use-drag-move";
import { useFileOps } from "@/hooks/use-file-ops";
import { useSelection } from "@/hooks/use-selection";
import { useToasts } from "@/hooks/use-toasts";
import { arrange } from "@/lib/files";
import { api } from "@/lib/rpc";
import { paperMask } from "@/lib/paper";
import { cn } from "@/lib/utils";
import { BoardMenuContent } from "./board-menu";
import { COL_WIDTH, Clipping } from "./clipping";
import { HtmlCanvas } from "./html-canvas";
import { boardWidth, columnCount, distribute, GAP } from "./masonry";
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
export function Board({ dir, cwd, busy, onPickFolder }: { dir: DirectoryState; cwd: string | null; busy: boolean; onPickFolder: () => void }) {
	const { listing, fresh, base, path } = dir;
	const folderKey = `${cwd}:${path}`;
	const entries = React.useMemo(() => (listing ? arrange(listing.entries, fresh) : []), [listing, fresh]);
	// HTML gets a wide live canvas above the grid; everything else keeps the masonry columns.
	const htmlEntries = React.useMemo(() => entries.filter((e) => e.kind === "html"), [entries]);
	const gridEntries = React.useMemo(() => entries.filter((e) => e.kind !== "html"), [entries]);
	const [viewing, setViewing] = React.useState<DirEntry | null>(null);

	const toaster = useToasts();
	const ops = useFileOps(dir, toaster);
	const selection = useSelection(entries, folderKey);
	const camera = useBoardViewport({ folderKey, ready: Boolean(listing && listing.path === path), onBackgroundClick: selection.clear });

	const open = (entry: DirEntry) => {
		dir.acknowledge(entry.path);
		if (entry.kind === "folder") dir.enter(entry.path);
		else setViewing(entry);
	};
	const { actions, selected, clipboard, dialog, closeDialog } = useBoardActions({ dir, cwd, entries, selection, ops, toaster, open });
	const cutPaths = React.useMemo(() => new Set(clipboard?.mode === "cut" ? clipboard.paths : []), [clipboard]);

	const dragMove = useDragMove({
		selected: selection.selected,
		onGrab: (entry) => selection.set([entry.path]),
		onDrop: (paths, dest) => void ops.move(paths, dest),
	});

	// Columns follow the panel width; each clipping keeps its column while the count holds.
	const cols = columnCount(gridEntries.length, camera.width);
	// HTML canvases span the panel, so the board is at least panel-wide when one is on it. The
	// masonry below stays at its column width, aligned left under the canvas.
	const contentWidth =
		htmlEntries.length > 0 ? Math.max(boardWidth(cols), Math.min(1800, Math.max(720, camera.width - 96))) : boardWidth(cols);
	const placed = React.useRef(new Map<string, number>());
	const placedKey = React.useRef("");
	if (placedKey.current !== `${folderKey}:${cols}`) {
		placedKey.current = `${folderKey}:${cols}`;
		placed.current = new Map();
	}
	// New files can add a column; keep the whole board in view unless the person has taken over.
	React.useLayoutEffect(camera.followLayout, [cols, entries.length, camera.followLayout]);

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
		if (mod && key === "a") act(selection.selectAll);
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
		else if ((e.key === "Backspace" || (e.altKey && e.key === "ArrowLeft")) && path) act(() => dir.enter(parentOf(path)));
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
				className={cn("absolute inset-0 touch-none", camera.panning ? "cursor-grabbing" : "cursor-grab")}
				style={{
					backgroundImage: "linear-gradient(var(--board-line) 1px, transparent 1px), linear-gradient(90deg, var(--board-line) 1px, transparent 1px)",
					backgroundSize: `${64 * camera.view.z}px ${64 * camera.view.z}px`,
					backgroundPosition: `${camera.view.x}px ${camera.view.y}px`,
				}}
			>
				<div ref={camera.content} className="absolute top-0 left-0 origin-top-left" style={{ width: contentWidth, transform: `translate(${camera.view.x}px, ${camera.view.y}px) scale(${camera.view.z})` }}>
					{base && cwd && listing && entries.length > 0 && (
						<div className="flex flex-col">
							{htmlEntries.length > 0 && (
								<HtmlCanvas
									entries={htmlEntries}
									base={base}
									fresh={fresh}
									selected={selection.selected}
									cut={cutPaths}
									onSelect={(e, ev) => selection.click(e, { ctrl: ev.ctrlKey || ev.metaKey, shift: ev.shiftKey })}
									onOpen={open}
									onPointerDown={dragMove.start}
									swallowClick={() => dragMove.justDragged.current}
								/>
							)}
							{gridEntries.length > 0 && (
								<div className="flex items-start" style={{ columnGap: GAP }}>
									{distribute(gridEntries, cols, placed.current).map((column, i) => (
										<div key={i} className="shrink-0" style={{ width: COL_WIDTH, paddingTop: i % 2 ? 30 : 0 }}>
											{column.map((entry) => (
												<Clipping
													key={entry.path}
													entry={entry}
													base={base}
													fresh={fresh.has(entry.path)}
													selected={selection.selected.has(entry.path)}
													cut={clipboard?.mode === "cut" && clipboard.paths.includes(entry.path)}
													dropActive={dragMove.target === entry.path}
													onSelect={(e, ev) => selection.click(e, { ctrl: ev.ctrlKey || ev.metaKey, shift: ev.shiftKey })}
													onOpen={open}
													onPointerDown={dragMove.start}
													swallowClick={() => dragMove.justDragged.current}
												/>
											))}
										</div>
									))}
								</div>
							)}
						</div>
					)}
				</div>
			</div>

			</ContextMenuTrigger>
			<BoardMenuContent target={menuTarget} selection={selected} hasClipboard={clipboard !== null} folders={entries.filter((e) => e.kind === "folder")} path={path} actions={actions} />
			</ContextMenu>

			<BoardHeader path={path} cwd={cwd} title={title} busy={busy} dropTarget={dragMove.target} onEnter={dir.enter} />

			<div data-no-pan className="absolute top-4 right-4 z-10 flex items-center gap-0.5 rounded-lg border bg-card/95 p-0.5 shadow-sm">
				<Tip label="Refresh">
					<Button variant="ghost" size="icon-sm" onClick={() => void dir.refresh()} aria-label="Refresh folder" disabled={!cwd}>
						<RefreshCwIcon className={cn(dir.loading && "animate-spin")} />
					</Button>
				</Tip>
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
		<div className="pointer-events-none absolute top-5 left-6 z-10 max-w-[60%]">
			{/* A slate paper label keeps the title legible over any part of the statue. */}
			<div className="clip relative inline-block max-w-full px-6 py-4" style={{ "--paper-mask": paperMask(2), "--clip-paper": "var(--slate-deep)", "--r": "-0.8deg" } as React.CSSProperties}>
				<span aria-hidden className="paper absolute -inset-2" />
				<div className="relative text-[oklch(0.985_0.004_245)]">
					<h2 className="font-display truncate text-[2.4rem] leading-[1.05] font-medium">{title}</h2>
					<nav aria-label="Folder path" data-no-pan className="pointer-events-auto mt-1.5 flex min-w-0 flex-wrap items-center gap-x-1 font-mono text-[11.5px] text-[oklch(0.93_0.015_245)]">
						{cwd && !path ? (
							<span className="truncate" title={cwd}>
								{cwd}
							</span>
						) : cwd ? (
							<>
								<button type="button" data-drop-path="" className={cn("rounded px-1 py-0.5 hover:bg-white/15", dropTarget === "" && "bg-white/30 ring-2 ring-white")} onClick={() => onEnter("")}>
									{folderName(cwd)}
								</button>
								{segments.map((seg, i) => {
									const target = segments.slice(0, i + 1).join("/");
									const last = i === segments.length - 1;
									return (
										<React.Fragment key={target}>
											<span aria-hidden className="opacity-60">/</span>
											<button type="button" data-drop-path={target} className={cn("rounded px-1 py-0.5 hover:bg-white/15", last && "font-semibold text-white", dropTarget === target && "bg-white/30 ring-2 ring-white")} onClick={() => onEnter(target)} aria-current={last ? "page" : undefined}>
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
			</div>
		</div>
	);
}

/** What the board says when there is nothing to show: no folder, loading, failure, or an empty folder. */
function BoardState({ dir, cwd, onPickFolder, empty }: { dir: DirectoryState; cwd: string | null; onPickFolder: () => void; empty: boolean }) {
	let body: React.ReactNode = null;

	if (!cwd) {
		body = (
			<>
				<p className="font-display text-2xl">Pick a folder to pin</p>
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
				<p className="font-display text-2xl">Nothing pinned yet</p>
				<p className="text-sm text-muted-foreground">Files the agent creates in this folder will drop onto the board.</p>
			</>
		);
	}
	if (!body) return null;

	return (
		<div data-no-pan className="pointer-events-none absolute inset-0 z-[5] grid place-items-center p-8">
			<div className="clip pointer-events-auto relative flex max-w-xs flex-col items-center gap-3 px-9 py-8 text-center" style={{ "--paper-mask": paperMask(4) } as React.CSSProperties}>
				<span aria-hidden className="paper absolute -inset-3" />
				<div className="relative flex flex-col items-center gap-3">{body}</div>
			</div>
		</div>
	);
}

/** What is being dragged, following the pointer, and where it would land. */
function DragGhost({ drag, target, cwd }: { drag: { label: string; x: number; y: number }; target: string | null; cwd: string | null }) {
	const where = target === null ? null : target === "" ? (cwd ? folderName(cwd) : "top folder") : folderName(target);
	return (
		<div className="pointer-events-none fixed z-50 flex flex-col gap-0.5 rounded-md bg-[var(--slate-deep)] px-3 py-1.5 text-sm text-[oklch(0.985_0.004_245)] shadow-lg" style={{ left: drag.x + 14, top: drag.y + 14 }}>
			<span className="max-w-56 truncate font-medium">{drag.label}</span>
			<span className="font-mono text-[11px] opacity-80">{where ? `Move to ${where}` : "Drop on a folder to move"}</span>
		</div>
	);
}
