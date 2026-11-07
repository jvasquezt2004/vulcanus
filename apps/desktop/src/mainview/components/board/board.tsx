import * as React from "react";
import { FolderOpenIcon, FolderSearchIcon, MaximizeIcon, MinusIcon, PlusIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import type { DirEntry } from "../../../shared/files";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { DirectoryState } from "@/hooks/use-directory";
import { useDragMove } from "@/hooks/use-drag-move";
import { useFileOps } from "@/hooks/use-file-ops";
import { useSelection } from "@/hooks/use-selection";
import { useToasts } from "@/hooks/use-toasts";
import { arrange } from "@/lib/files";
import { api } from "@/lib/rpc";
import { paperMask } from "@/lib/paper";
import { cn } from "@/lib/utils";
import { BoardMenuContent, type MenuActions } from "./board-menu";
import { COL_WIDTH, Clipping } from "./clipping";
import { NameDialog, type NameDialogSpec } from "./name-dialog";
import { Toasts } from "./toasts";
import { Viewer } from "./viewer";

const NEW_FILE_EXTENSIONS = [".txt", ".md", ".json", ".py", ".ts", ".html", ".css", ".csv"];
const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

const GAP = 34;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Rough height of each kind of clipping, so columns stay balanced before images have loaded. */
const ESTIMATE: Record<DirEntry["kind"], number> = { folder: 110, image: 220, audio: 114, video: 176, pdf: 270, text: 156, archive: 104, other: 106 };

/**
 * Masonry: each entry goes to the currently shortest column, left to right, so the newest
 * (first in order) lands top-left. Explicit columns instead of CSS multicol, which drops
 * items into a single column when they contain absolutely positioned children.
 */
function distribute(entries: DirEntry[], cols: number, placed: Map<string, number>): DirEntry[][] {
	const columns: DirEntry[][] = Array.from({ length: cols }, () => []);
	const heights = new Array<number>(cols).fill(0);
	const place = (entry: DirEntry, col: number) => {
		columns[col]!.push(entry);
		heights[col]! += ESTIMATE[entry.kind] + 36;
	};
	// Clippings already on the board keep their column, so a new file drops in without shoving the rest around.
	const arrivals: DirEntry[] = [];
	for (const entry of entries) {
		const col = placed.get(entry.path);
		if (col !== undefined && col < cols) place(entry, col);
		else arrivals.push(entry);
	}
	for (const entry of arrivals) {
		let target = 0;
		for (let i = 1; i < cols; i++) if (heights[i]! < heights[target]!) target = i;
		placed.set(entry.path, target);
		// New arrivals go on top of their column.
		columns[target]!.unshift(entry);
		heights[target]! += ESTIMATE[entry.kind] + 36;
	}
	return columns;
}

interface View {
	x: number;
	y: number;
	z: number;
}

function folderName(path: string): string {
	return path.replace(/\/+$/, "").split("/").pop() || path;
}

export function Board({ dir, cwd, busy, onPickFolder }: { dir: DirectoryState; cwd: string | null; busy: boolean; onPickFolder: () => void }) {
	const { listing, fresh, base, path } = dir;
	const entries = React.useMemo(() => (listing ? arrange(listing.entries, fresh) : []), [listing, fresh]);

	const viewport = React.useRef<HTMLDivElement>(null);
	const content = React.useRef<HTMLDivElement>(null);
	const [view, setView] = React.useState<View>({ x: 48, y: 150, z: 1 });
	const fittedFor = React.useRef<string | null>(null);
	/** Once the person pans or zooms, live updates stop re-fitting the board under them. */
	const userMoved = React.useRef(false);
	const [viewing, setViewing] = React.useState<DirEntry | null>(null);

	// ---- explorer behaviour: selection, clipboard, dialogs, drag ----
	const toaster = useToasts();
	const ops = useFileOps(dir, toaster);
	const selection = useSelection(entries, `${cwd}:${path}`);
	const [clipboard, setClipboard] = React.useState<{ mode: "cut" | "copy"; paths: string[] } | null>(null);
	const [dialog, setDialog] = React.useState<NameDialogSpec | null>(null);
	const [menuTarget, setMenuTarget] = React.useState<DirEntry | null>(null);
	React.useEffect(() => setClipboard(null), [cwd]);

	const selectedEntries = React.useMemo(() => entries.filter((e) => selection.selected.has(e.path)), [entries, selection.selected]);
	const selectedPaths = selectedEntries.map((e) => e.path);

	const dragMove = useDragMove({
		selected: selection.selected,
		onGrab: (entry) => selection.set([entry.path]),
		onDrop: (paths, dest) => void ops.move(paths, dest),
	});

	// Columns follow the panel width (so text stays readable at ~full zoom); tall boards scroll.
	const [vpWidth, setVpWidth] = React.useState(0);
	const byCount = Math.ceil(Math.sqrt(entries.length) * 1.15);
	const byWidth = vpWidth > 0 ? Math.floor((vpWidth - 96 + GAP) / (COL_WIDTH + GAP)) : byCount;
	const cols = clamp(Math.min(byCount, byWidth), 2, 6);
	const width = cols * COL_WIDTH + (cols - 1) * GAP;
	const placed = React.useRef(new Map<string, number>());
	const placedKey = React.useRef("");
	if (placedKey.current !== `${cwd}:${path}:${cols}`) {
		placedKey.current = `${cwd}:${path}:${cols}`;
		placed.current = new Map();
	}

	const fit = React.useCallback(() => {
		const vp = viewport.current;
		const ct = content.current;
		if (!vp || !ct || vp.clientWidth === 0) return; // hidden (narrow layout) or not laid out yet
		// Fit the width; shrink for height only down to 70%, beyond that the board scrolls.
		const z = clamp(Math.min(1, (vp.clientWidth - 96) / ct.offsetWidth, Math.max(0.7, (vp.clientHeight - 200) / ct.offsetHeight)), MIN_ZOOM, 1);
		userMoved.current = false;
		setView({ z, x: Math.max(32, (vp.clientWidth - ct.offsetWidth * z) / 2), y: 150 });
	}, []);

	// Fit once per folder, as soon as its first listing is laid out; live updates keep the person's view.
	React.useLayoutEffect(() => {
		if (!listing || listing.path !== path || fittedFor.current === `${cwd}:${path}`) return;
		fittedFor.current = `${cwd}:${path}`;
		fit();
	}, [listing, path, cwd, fit]);

	// The window (or the narrow-layout toggle) resized the board: refit unless the person has taken over.
	React.useEffect(() => {
		const vp = viewport.current;
		if (!vp) return;
		const observer = new ResizeObserver(() => {
			setVpWidth(vp.clientWidth);
			if (!userMoved.current && fittedFor.current !== null) fit();
		});
		observer.observe(vp);
		return () => observer.disconnect();
	}, [fit]);

	// New files can add a column; keep the whole board in view unless the person has taken over.
	React.useLayoutEffect(() => {
		if (!userMoved.current && fittedFor.current === `${cwd}:${path}`) fit();
	}, [cols, entries.length, cwd, path, fit]);

	// Leaving a folder closes what was open in it.
	React.useEffect(() => setViewing(null), [path, cwd]);
	// A file that vanishes can't stay open.
	React.useEffect(() => {
		if (viewing && listing && !listing.entries.some((e) => e.path === viewing.path)) setViewing(null);
	}, [listing, viewing]);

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

	const drag = React.useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
	const [panning, setPanning] = React.useState(false);
	const onPointerDown = (e: React.PointerEvent) => {
		if (e.button !== 0 || (e.target as HTMLElement).closest("[data-clip],[data-no-pan]")) return;
		e.currentTarget.parentElement?.focus({ preventScroll: true }); // so shortcuts work after clicking the board
		drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
		setPanning(true);
		e.currentTarget.setPointerCapture(e.pointerId);
	};
	const onPointerMove = (e: React.PointerEvent) => {
		const d = drag.current;
		if (!d) return;
		if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
		if (!d.moved) {
			d.moved = true;
			userMoved.current = true;
		}
		setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }));
	};
	const endDrag = () => {
		// A click on empty board (no drag) deselects, like an explorer.
		if (drag.current && !drag.current.moved) selection.clear();
		drag.current = null;
		setPanning(false);
	};
	const open = (entry: DirEntry) => {
		dir.acknowledge(entry.path);
		if (entry.kind === "folder") dir.enter(entry.path);
		else setViewing(entry);
	};

	const paste = async (dest: string) => {
		if (!clipboard) return;
		const result = clipboard.mode === "cut" ? await ops.move(clipboard.paths, dest) : await ops.copy(clipboard.paths, dest);
		if (!result) return;
		if (clipboard.mode === "cut") setClipboard(null);
		if (dest === path) selection.set(result);
	};
	const askName = (spec: Omit<NameDialogSpec, "onSubmit">, run: (name: string, onError: (m: string) => void) => Promise<string | string[] | null>) =>
		setDialog({
			...spec,
			onSubmit: async (name) => {
				let problem: string | null = null;
				const result = await run(name, (m) => (problem = m));
				if (result && !problem) selection.set(Array.isArray(result) ? result : [result]);
				return problem;
			},
		});
	const actions: MenuActions = {
		open,
		openWith: (entry) => void api.openPath({ path: entry.path }),
		reveal: (p) => void ops.reveal(p),
		cut: () => selectedPaths.length > 0 && setClipboard({ mode: "cut", paths: selectedPaths }),
		copy: () => selectedPaths.length > 0 && setClipboard({ mode: "copy", paths: selectedPaths }),
		paste: (dest) => void paste(dest),
		rename: (entry) => askName({ title: "Rename", label: "New name", initial: entry.name, submit: "Rename" }, (name, onError) => ops.rename(entry.path, name, onError)),
		moveTo: (dest) => selectedPaths.length > 0 && void ops.move(selectedPaths, dest),
		compress: () =>
			selectedEntries.length > 0 &&
			askName(
				{
					title: "Compress",
					description: `${selectedEntries.length} ${selectedEntries.length === 1 ? "item" : "items"} into a zip archive, next to the original.`,
					label: "Archive name",
					initial: selectedEntries.length === 1 ? selectedEntries[0]!.name.replace(/\.[^.]+$/, "") : "Archive",
					suffix: ".zip",
					submit: "Compress",
				},
				(name, onError) => ops.compress(selectedPaths, name, onError),
			),
		extract: (entry) => void ops.extract(entry.path).then((result) => result && selection.set([result])),
		copyPath: (entry) => {
			navigator.clipboard.writeText(`${cwd}/${entry.path}`).then(
				() => toaster.info("Path copied"),
				() => toaster.error("Couldn't copy the path."),
			);
		},
		trash: () => selectedPaths.length > 0 && void ops.trash(selectedPaths),
		newFile: () =>
			askName(
				{ title: "New file", description: `In ${path ? `“${path}”` : "the top folder"}. Add any extension.`, label: "File name", initial: "untitled.txt", submit: "Create", extensions: NEW_FILE_EXTENSIONS },
				(name, onError) => ops.createFile(path, name, onError),
			),
		newFolder: () => askName({ title: "New folder", label: "Folder name", initial: "New folder", submit: "Create" }, (name, onError) => ops.createFolder(path, name, onError)),
		selectAll: selection.selectAll,
		refresh: () => void dir.refresh(),
	};

	/** Arrow keys move the selection to the nearest clipping in that direction, as on a grid. */
	const moveSelection = (key: string) => {
		const slots = [...(viewport.current?.querySelectorAll<HTMLElement>("[data-clip]") ?? [])];
		if (slots.length === 0) return;
		const center = (el: Element) => {
			const r = el.getBoundingClientRect();
			return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
		};
		const from = slots.find((el) => selection.selected.has(el.dataset.path ?? "")) ?? slots[0]!;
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
		const next = best?.el ?? (selection.selected.size === 0 ? from : null);
		if (!next) return;
		selection.set([next.dataset.path!]);
		next.querySelector("button")?.focus({ preventScroll: true });
	};

	const onKeyDown = (e: React.KeyboardEvent) => {
		if ((e.target as HTMLElement).closest("input,textarea") || dialog || viewing) return;
		const mod = e.ctrlKey || e.metaKey;
		const key = e.key.toLowerCase();
		const act = (fn: () => void) => (e.preventDefault(), fn());
		if (mod && key === "a") act(selection.selectAll);
		else if (mod && key === "c") act(actions.copy);
		else if (mod && key === "x") act(actions.cut);
		else if (mod && key === "v") act(() => void paste(path));
		else if (e.key === "Delete") act(actions.trash);
		else if (e.key === "F2" && selectedEntries.length === 1) act(() => actions.rename(selectedEntries[0]!));
		else if (e.key === "Enter" && selectedEntries.length === 1) act(() => open(selectedEntries[0]!));
		else if (e.key === "Escape") selection.clear();
		else if (e.key.startsWith("Arrow") && !e.altKey) act(() => moveSelection(e.key));
		else if ((e.key === "Backspace" || (e.altKey && e.key === "ArrowLeft")) && path) act(() => dir.enter(parentOf(path)));
		else if (!mod && (e.key === "+" || e.key === "=")) zoomAt(1.2);
		else if (!mod && e.key === "-") zoomAt(1 / 1.2);
		else if (!mod && e.key === "0") fit();
	};

	/** Right-click: act on the clipping under the pointer (selecting it first, as an explorer does). */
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
				ref={viewport}
				onContextMenu={onContextMenu}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={endDrag}
				onPointerCancel={endDrag}
				className={cn("absolute inset-0 touch-none", panning ? "cursor-grabbing" : "cursor-grab")}
				style={{
					backgroundImage: "linear-gradient(var(--board-line) 1px, transparent 1px), linear-gradient(90deg, var(--board-line) 1px, transparent 1px)",
					backgroundSize: `${64 * view.z}px ${64 * view.z}px`,
					backgroundPosition: `${view.x}px ${view.y}px`,
				}}
			>
				<div ref={content} className="absolute top-0 left-0 origin-top-left" style={{ width, transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
					{base && cwd && listing && entries.length > 0 && (
						<div className="flex items-start" style={{ columnGap: GAP }}>
							{distribute(entries, cols, placed.current).map((column, i) => (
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
			</div>

			</ContextMenuTrigger>
			<BoardMenuContent target={menuTarget} selection={selectedEntries} hasClipboard={clipboard !== null} folders={entries.filter((e) => e.kind === "folder")} path={path} actions={actions} />
			</ContextMenu>

			<BoardHeader path={path} cwd={cwd} title={title} busy={busy} dropTarget={dragMove.target} onEnter={dir.enter} />

			<div data-no-pan className="absolute top-4 right-4 z-10 flex items-center gap-0.5 rounded-lg border bg-card/95 p-0.5 shadow-sm">
				<Tip label="Refresh">
					<Button variant="ghost" size="icon-sm" onClick={() => void dir.refresh()} aria-label="Refresh folder" disabled={!cwd}>
						<RefreshCwIcon className={cn(dir.loading && "animate-spin")} />
					</Button>
				</Tip>
				<Tip label="Zoom out (-)">
					<Button variant="ghost" size="icon-sm" onClick={() => zoomAt(1 / 1.2)} aria-label="Zoom out">
						<MinusIcon />
					</Button>
				</Tip>
				<span className="w-10 text-center font-mono text-[11px] text-muted-foreground">{Math.round(view.z * 100)}%</span>
				<Tip label="Zoom in (+)">
					<Button variant="ghost" size="icon-sm" onClick={() => zoomAt(1.2)} aria-label="Zoom in">
						<PlusIcon />
					</Button>
				</Tip>
				<Tip label="Fit to window (0)">
					<Button variant="ghost" size="icon-sm" onClick={fit} aria-label="Fit board to window">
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

			{fresh.size > 0 && userMoved.current && !viewing && (
				<Button data-no-pan size="sm" onClick={fit} className="absolute bottom-5 left-1/2 z-10 -translate-x-1/2 bg-ember text-ember-foreground shadow-md hover:bg-ember/90">
					{fresh.size} new {fresh.size === 1 ? "file" : "files"} · show
				</Button>
			)}

			<BoardState dir={dir} cwd={cwd} onPickFolder={onPickFolder} empty={entries.length === 0} />

			<Toasts toaster={toaster} />
			<NameDialog spec={dialog} onClose={() => setDialog(null)} />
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
