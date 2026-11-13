import * as React from "react";
import { FileArchiveIcon, FileIcon, FileTextIcon, FolderIcon, PauseIcon, PlayIcon } from "lucide-react";
import type { DirEntry } from "../../../shared/files";
import { useInView } from "@/hooks/use-in-view";
import { useCapabilities } from "@/lib/capabilities";
import { fileUrl, formatAgo, formatBytes, formatDuration } from "@/lib/files";
import { hashName, paperMask } from "@/lib/paper";
import { openPdf, renderPdfPage } from "@/lib/pdf";
import { cn } from "@/lib/utils";


/** Column width; clippings vary around it so the board reads pinned by hand, not tiled. */
export const COL_WIDTH = 232;
const WIDTH: Record<DirEntry["kind"], number> = { folder: 196, text: 208, pdf: 190, audio: 232, image: 232, video: 224, archive: 188, other: 188, html: 232 };

interface ClippingProps {
	entry: DirEntry;
	base: string;
	fresh: boolean;
	selected: boolean;
	/** Waiting to be moved by a paste. */
	cut: boolean;
	/** A drag is hovering over this folder. */
	dropActive: boolean;
	onSelect: (entry: DirEntry, event: React.MouseEvent) => void;
	onOpen: (entry: DirEntry) => void;
	onPointerDown: (event: React.PointerEvent, entry: DirEntry) => void;
	/** True once to ignore the click that ends a drag. */
	swallowClick: () => boolean;
}

/** One file or folder pinned to the board as a paper clipping with a ragged edge. */
export function Clipping({ entry, base, fresh, selected, cut, dropActive, onSelect, onOpen, onPointerDown, swallowClick }: ClippingProps) {
	const hash = hashName(entry.name);
	const tilt = ((hash % 521) / 100 - 2.6).toFixed(2); // -2.6deg .. +2.6deg, stable per name
	const nudge = (hash >> 7) % 20; // px, so edges do not line up
	const isFolder = entry.kind === "folder";
	const url = fileUrl(base, entry.path);

	return (
		// The slot never moves: hover is tracked on it, and only the card inside animates. A card that
		// moves out from under the pointer would otherwise flicker its own hover state.
		<div
			data-clip
			data-path={entry.path}
			data-drop-path={isFolder ? entry.path : undefined}
			data-selected={selected || undefined}
			data-cut={cut || undefined}
			data-drop-active={dropActive || undefined}
			onPointerDown={(event) => onPointerDown(event, entry)}
			onClick={(event) => {
				if (swallowClick()) return;
				event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
				onSelect(entry, event);
			}}
			onDoubleClick={() => onOpen(entry)}
			className="clip-slot mb-9 cursor-default select-none"
			style={{ width: WIDTH[entry.kind], marginLeft: nudge } as React.CSSProperties}
		>
			<div
				className={cn("clip-card", fresh && "clip-fresh")}
				style={{ "--r": `${tilt}deg`, "--paper-mask": paperMask(hash >> 3), "--clip-paper": isFolder ? "var(--slate)" : undefined } as React.CSSProperties}
			>
				{/* Soft contact shadow that fades in on hover; opacity is all that animates. */}
				<span aria-hidden className="clip-shade" />
				{/* The silhouette shadow is static, so the masked paper is rasterized once. */}
				<span aria-hidden className="clip-edge">
					<span className="paper absolute inset-0" />
				</span>
				<div className={cn("relative p-2.5", isFolder && "pt-5 text-[oklch(0.98_0.005_245)]")}>
					{isFolder && <span aria-hidden className="paper absolute -top-3 left-2 h-4 w-16 bg-[var(--slate)]" style={{ "--paper-mask": paperMask((hash >> 5) + 2) } as React.CSSProperties} />}
					<Body entry={entry} url={url} />
					<Caption entry={entry} />
				</div>
				{/* Keyboard target. Clicks bubble to the slot (select); Enter opens, like an explorer. */}
				<button
					type="button"
					aria-label={isFolder ? `Folder ${entry.name}` : entry.name}
					aria-pressed={selected}
					onKeyDown={(event) => {
						if (event.key === "Enter") {
							event.preventDefault();
							onOpen(entry);
						}
					}}
					className="absolute -inset-2 z-[1] rounded-sm outline-offset-4"
				/>
				{fresh && (
					<span className="absolute -top-3 -right-3 z-[3] rotate-[6deg] bg-ember px-2.5 py-1 font-mono text-[12px] leading-none font-bold tracking-wide text-ember-foreground shadow-md">NEW</span>
				)}
			</div>
		</div>
	);
}

function Caption({ entry }: { entry: DirEntry }) {
	const meta = entry.kind === "folder" ? `${entry.children ?? 0} ${entry.children === 1 ? "item" : "items"}` : `${formatBytes(entry.size)} · ${formatAgo(entry.mtimeMs)}`;
	return (
		<div className="mt-2 min-w-0">
			<p className="truncate text-[13px] leading-tight font-medium" title={entry.name}>
				{entry.name}
			</p>
			<p className={cn("mt-0.5 truncate font-mono text-[12px] leading-tight", entry.kind === "folder" ? "text-white/95" : "text-muted-foreground")}>{meta}</p>
		</div>
	);
}

function Body({ entry, url }: { entry: DirEntry; url: string }) {
	switch (entry.kind) {
		case "folder":
			return (
				<div className="flex h-12 items-center">
					<FolderIcon className="size-8 opacity-90" strokeWidth={1.4} />
				</div>
			);
		case "image":
			return <ImageThumb url={url} ext={entry.ext} />;
		case "audio":
			return <AudioStrip url={url} />;
		case "video":
			return <VideoThumb url={url} />;
		case "pdf":
			return <PdfThumb url={url} />;
		case "text":
			return <TextExcerpt url={url} />;
		case "archive":
			return (
				<div className="flex h-16 items-center gap-2.5 bg-muted/60 px-3 text-muted-foreground">
					<FileArchiveIcon className="size-6 shrink-0" strokeWidth={1.4} />
					<span className="truncate font-mono text-xs">{entry.ext ? `.${entry.ext}` : "archive"}</span>
				</div>
			);
		default:
			return (
				<div className="flex h-16 items-center gap-2 bg-muted/60 px-3 text-muted-foreground">
					<FileIcon className="size-5 shrink-0" strokeWidth={1.4} />
					<span className="truncate font-mono text-xs">{entry.ext ? `.${entry.ext}` : "file"}</span>
				</div>
			);
	}
}

function ImageThumb({ url, ext }: { url: string; ext: string }) {
	const [state, setState] = React.useState<"loading" | "ready" | "error">("loading");
	if (state === "error") {
		return (
			<div className="flex h-16 items-center gap-2 bg-muted/60 px-3 text-muted-foreground">
				<FileIcon className="size-5 shrink-0" strokeWidth={1.4} />
				<span className="truncate font-mono text-xs">.{ext} could not be shown</span>
			</div>
		);
	}
	return (
		<div className={cn("bg-muted", state === "loading" && "min-h-24 animate-pulse")}>
			<img src={url} alt="" loading="lazy" decoding="async" draggable={false} onLoad={() => setState("ready")} onError={() => setState("error")} className="block max-h-72 w-full object-cover" />
		</div>
	);
}

// Only one clip plays at a time.
let playing: HTMLAudioElement | null = null;

/** Audio card. The `<audio>` element only exists once Play is pressed (see `useCapabilities`). */
function VideoThumb({ url }: { url: string }) {
	const { media } = useCapabilities();
	if (media !== true) {
		return (
			<div className="flex h-16 items-center gap-2 bg-muted/60 px-3 text-muted-foreground">
				<FileIcon className="size-5 shrink-0" strokeWidth={1.4} />
				<span className="truncate font-mono text-xs">{media === false ? "playback unavailable" : "video"}</span>
			</div>
		);
	}
	return (
		<div className="relative">
			<video src={`${url}#t=0.1`} preload="metadata" muted playsInline className="block max-h-56 w-full bg-ink/80 object-cover" />
			<span className="absolute inset-0 grid place-items-center">
				<span className="grid size-9 place-items-center rounded-full bg-ink/70 text-paper">
					<PlayIcon className="size-4 translate-x-px" />
				</span>
			</span>
		</div>
	);
}

function AudioStrip({ url }: { url: string }) {
	const { media, mediaHint } = useCapabilities();
	const audio = React.useRef<HTMLAudioElement>(null);
	const [armed, setArmed] = React.useState(false);
	const [on, setOn] = React.useState(false);
	const [time, setTime] = React.useState(0);
	const [duration, setDuration] = React.useState(0);

	const toggle = () => {
		if (!armed) return setArmed(true); // the element mounts with autoPlay
		const el = audio.current;
		if (!el) return;
		if (el.paused) {
			if (playing && playing !== el) playing.pause();
			playing = el;
			void el.play();
		} else el.pause();
	};
	const unavailable = media === false;

	return (
		<div className="flex items-center gap-2.5 bg-muted/60 p-2.5">
			{armed && media && (
				<audio
					ref={audio}
					src={url}
					autoPlay
					preload="metadata"
					onPlay={(e) => {
						if (playing && playing !== e.currentTarget) playing.pause();
						playing = e.currentTarget;
						setOn(true);
					}}
					onPause={() => setOn(false)}
					onEnded={() => setTime(0)}
					onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
					onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
				/>
			)}
			<button
				type="button"
				onClick={(e) => {
					e.stopPropagation();
					toggle();
				}}
				disabled={media !== true}
				title={unavailable ? mediaHint : undefined}
				aria-label={on ? "Pause" : "Play"}
				className="relative z-[2] grid size-9 shrink-0 cursor-pointer place-items-center rounded-full bg-primary text-primary-foreground transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:scale-100"
			>
				{on ? <PauseIcon className="size-4" /> : <PlayIcon className="size-4 translate-x-px" />}
			</button>
			<div className="min-w-0 flex-1">
				<div className="h-1 overflow-hidden rounded-full bg-foreground/15">
					<div className="h-full bg-ember" style={{ width: duration ? `${(time / duration) * 100}%` : "0%" }} />
				</div>
				<p className="mt-1.5 truncate font-mono text-[12px] text-muted-foreground">
					{unavailable ? "playback unavailable" : armed ? `${formatDuration(time)} / ${duration ? formatDuration(duration) : "…"}` : "click to play"}
				</p>
			</div>
		</div>
	);
}

function PdfThumb({ url }: { url: string }) {
	const [ref, seen] = useInView<HTMLDivElement>();
	const canvas = React.useRef<HTMLCanvasElement>(null);
	const [state, setState] = React.useState<"loading" | "ready" | "error">("loading");
	const [pages, setPages] = React.useState(0);

	React.useEffect(() => {
		if (!seen || !canvas.current) return;
		const target = canvas.current;
		const doc = openPdf(url);
		let cancelled = false;
		doc.promise
			.then(async (pdf) => {
				setPages(pdf.numPages);
				const page = await pdf.getPage(1);
				if (cancelled) return;
				await renderPdfPage(page, target, WIDTH.pdf - 20).promise;
				if (!cancelled) setState("ready");
			})
			.catch(() => !cancelled && setState("error"));
		return () => {
			cancelled = true;
			doc.destroy();
		};
	}, [seen, url]);

	return (
		<div ref={ref} className="relative min-h-24 bg-white dark:brightness-90">
			<canvas ref={canvas} className={cn("block", state !== "ready" && "invisible")} />
			{state === "loading" && <div className="absolute inset-0 animate-pulse bg-muted" />}
			{state === "error" && (
				<div className="absolute inset-0 grid place-items-center gap-1 text-muted-foreground">
					<FileTextIcon className="size-6" strokeWidth={1.4} />
				</div>
			)}
			{pages > 0 && <span className="absolute right-1 bottom-1 bg-ink/80 px-1.5 py-0.5 font-mono text-[11px] leading-none text-paper">{pages} p</span>}
		</div>
	);
}

function TextExcerpt({ url }: { url: string }) {
	const [ref, seen] = useInView<HTMLPreElement>();
	const [text, setText] = React.useState<string>();

	React.useEffect(() => {
		if (!seen) return;
		let cancelled = false;
		fetch(url, { headers: { Range: "bytes=0-1199" } })
			.then((r) => r.text())
			.then((t) => !cancelled && setText(t))
			.catch(() => !cancelled && setText(""));
		return () => {
			cancelled = true;
		};
	}, [seen, url]);

	return (
		<pre ref={ref} className="max-h-36 min-h-14 overflow-hidden bg-muted/60 p-2 font-mono text-[11.5px] leading-snug whitespace-pre text-muted-foreground [mask-image:linear-gradient(to_right,#000_82%,transparent),linear-gradient(to_bottom,#000_70%,transparent)] [mask-composite:intersect] [-webkit-mask-composite:source-in]">
			{text === undefined ? " " : text.split("\n").slice(0, 9).join("\n")}
		</pre>
	);
}
