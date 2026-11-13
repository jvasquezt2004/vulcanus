import * as React from "react";
import { FileCodeIcon, MaximizeIcon, RotateCwIcon } from "lucide-react";
import type { DirEntry } from "../../../shared/files";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useInView } from "@/hooks/use-in-view";
import { fileUrl, formatAgo, formatBytes } from "@/lib/files";
import { hashName, paperMask } from "@/lib/paper";
import { cn } from "@/lib/utils";

/** Height of the embedded frame, in board pixels. Wide enough to use a chart without opening it. */
const HEIGHT = 520;

interface HtmlCanvasProps {
	entries: DirEntry[];
	base: string;
	fresh: ReadonlySet<string>;
	selected: ReadonlySet<string>;
	cut: ReadonlySet<string>;
	onSelect: (entry: DirEntry, event: React.MouseEvent) => void;
	onOpen: (entry: DirEntry) => void;
	onPointerDown: (event: React.PointerEvent, entry: DirEntry) => void;
	/** True once to ignore the click that ends a drag. */
	swallowClick: () => boolean;
}

/**
 * HTML files render on the board itself, one wide card per file, newest first. The page inside is
 * sandboxed by the native server (opaque origin, no network), so it stays interactive without
 * access to the app. Double-click or the fullscreen button opens it in the viewer.
 */
export function HtmlCanvas({ entries, base, fresh, selected, cut, onSelect, onOpen, onPointerDown, swallowClick }: HtmlCanvasProps) {
	return (
		<div className="mb-6 flex flex-col" style={{ gap: 30 }}>
			{entries.map((entry) => (
				<HtmlCard
					key={entry.path}
					entry={entry}
					base={base}
					fresh={fresh.has(entry.path)}
					selected={selected.has(entry.path)}
					cut={cut.has(entry.path)}
					onSelect={onSelect}
					onOpen={onOpen}
					onPointerDown={onPointerDown}
					swallowClick={swallowClick}
				/>
			))}
		</div>
	);
}

interface HtmlCardProps extends Omit<HtmlCanvasProps, "entries" | "fresh" | "selected" | "cut"> {
	entry: DirEntry;
	fresh: boolean;
	selected: boolean;
	cut: boolean;
}

function HtmlCard({ entry, base, fresh, selected, cut, onSelect, onOpen, onPointerDown, swallowClick }: HtmlCardProps) {
	const hash = hashName(entry.name);
	const tilt = ((hash % 381) / 100 - 1.9).toFixed(2); // subtler than small clippings: -1.9deg .. +1.9deg
	const url = fileUrl(base, entry.path);
	const [ref, seen] = useInView<HTMLDivElement>("600px");
	const [reload, setReload] = React.useState(0);

	return (
		<div
			data-clip
			data-path={entry.path}
			data-selected={selected || undefined}
			data-cut={cut || undefined}
			onPointerDown={(event) => onPointerDown(event, entry)}
			className="html-slot relative"
		>
			<div
				className={cn("clip-card", fresh && "clip-fresh")}
				style={{ "--r": `${tilt}deg`, "--paper-mask": paperMask(hash >> 3) } as React.CSSProperties}
			>
				<span aria-hidden className="clip-edge">
					<span className="paper absolute inset-0" />
				</span>
				<div className="relative flex flex-col overflow-hidden bg-card">
					{/* The header is the drag handle: the frame below owns its own pointer events. */}
					<header
						onClick={(event) => {
							if (swallowClick()) return;
							onSelect(entry, event);
						}}
						onDoubleClick={() => onOpen(entry)}
						className="flex cursor-grab select-none items-center gap-2 border-b bg-muted/50 px-3 py-1.5"
					>
						<FileCodeIcon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.6} />
						<div className="min-w-0 flex-1">
							<p className="truncate text-[13px] leading-tight font-medium" title={entry.name}>
								{entry.name}
							</p>
							<p className="truncate font-mono text-[11px] leading-tight text-muted-foreground">
								{formatBytes(entry.size)} · {formatAgo(entry.mtimeMs)} · live preview
							</p>
						</div>
						{fresh && (
							<span className="pointer-events-none rotate-[4deg] bg-ember px-2 py-0.5 font-mono text-[11px] leading-none font-bold tracking-wide text-ember-foreground shadow-sm">NEW</span>
						)}
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label="Reload preview"
									onClick={(event) => {
										event.stopPropagation();
										setReload((n) => n + 1);
									}}
								>
									<RotateCwIcon />
								</Button>
							</TooltipTrigger>
							<TooltipContent>Reload the page</TooltipContent>
						</Tooltip>
						<Button
							variant="ghost"
							size="sm"
							onClick={(event) => {
								event.stopPropagation();
								onOpen(entry);
							}}
						>
							<MaximizeIcon /> Fullscreen
						</Button>
					</header>
					<div ref={ref} className="relative bg-white" style={{ height: HEIGHT }}>
						{seen ? (
							// `sandbox` without allow-same-origin gives the page an opaque origin: no app,
							// no storage, no same-origin reads. The server also sends a sandboxing CSP.
							<iframe key={reload} src={url} title={entry.name} sandbox="allow-scripts" className="absolute inset-0 size-full border-0" />
						) : (
							<div className="absolute inset-0 animate-pulse bg-muted/60" />
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
