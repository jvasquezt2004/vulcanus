import * as React from "react";
import { FileArchiveIcon, FileIcon, FolderIcon, PauseIcon, PlayIcon } from "lucide-react";
import type { DirEntry } from "../../../shared/files";
import { useInView } from "@/hooks/use-in-view";
import { useCapabilities } from "@/lib/capabilities";
import { fileUrl, formatAgo, formatBytes, formatDuration } from "@/lib/files";
import { type Density, GEOMETRY } from "@/lib/board-view";
import { hashName } from "@/lib/paper";
import { openPdf, renderPdfPage } from "@/lib/pdf";
import { api } from "@/lib/rpc";
import { cn } from "@/lib/utils";

/** Videos are landscape: their card spans two columns so the whole frame shows. */
export const span = (kind: DirEntry["kind"]) => (kind === "video" ? 2 : 1);

/** Card widths at Large; they scale with the column at the other sizes. */
const LARGE: Record<DirEntry["kind"], number> = { folder: 196, text: 208, pdf: 190, audio: 232, image: 232, video: 0, archive: 188, other: 188, html: 232 };

export function cardWidth(kind: DirEntry["kind"], density: Density = "large"): number {
	const g = GEOMETRY[density];
	if (span(kind) === 2) return 2 * g.column + g.gap;
	return density === "small" ? (kind === "folder" ? 116 : 112) : Math.round(LARGE[kind] * g.scale);
}

const RADII: Record<Density, number> = { large: 20, medium: 16, small: 13 };

/** The board's size, for every card on it. */
export const DensityContext = React.createContext<Density>("large");
/** The thin band of the card's own glass left around a file's face. */
const RIM = 5;

/** Seven deep, muted cloth colours (tokens --folder-0 … --folder-6). No orange: that is the forge light's. */
const FOLDER_TONES = 7;
const toneIndex = (name: string) => (hashName(name) >>> 11) % FOLDER_TONES;

/**
 * Colours for the folders on one board: each takes the colour its name prefers unless a sibling
 * (earlier by name) already has it, then the next free one, so neighbours always differ while a
 * folder keeps its colour as long as its siblings do. Same rule as the macOS app.
 */
export function folderTones(names: string[]): Map<string, number> {
	const taken = new Set<number>();
	const out = new Map<string, number>();
	for (const name of [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }))) {
		let index = toneIndex(name);
		if (taken.size < FOLDER_TONES) while (taken.has(index)) index = (index + 1) % FOLDER_TONES;
		taken.add(index);
		out.set(name, index);
	}
	return out;
}

interface ClippingProps {
	entry: DirEntry;
	base: string;
	fresh: boolean;
	/** Still being written (modified within the last moments): the forge light breathes. */
	writing?: boolean;
	selected: boolean;
	/** Waiting to be moved by a paste. */
	cut: boolean;
	/** A drag is hovering over this folder. */
	dropActive: boolean;
	/** For folders: its colour among its siblings. */
	tone?: number;
	/** Being carried by a drag (board pixels from rest, and a sway in degrees), or parked where dropped. */
	carry?: { x: number; y: number; sway: number };
	onSelect: (entry: DirEntry, event: React.MouseEvent) => void;
	onOpen: (entry: DirEntry) => void;
	onPointerDown: (event: React.PointerEvent, entry: DirEntry) => void;
	/** True once to ignore the click that ends a drag. */
	swallowClick: () => boolean;
}

/** One file or folder on the board: a softly rounded card of tinted glass, shaped by what it holds. */
export function Clipping({ entry, base, fresh, writing = false, selected, cut, dropActive, tone, carry, onSelect, onOpen, onPointerDown, swallowClick }: ClippingProps) {
	const density = React.useContext(DensityContext);
	const RADIUS = RADII[density];
	const hash = hashName(entry.name);
	const tilt = ((hash % 301) / 100 - 1.5).toFixed(2); // -1.5deg .. +1.5deg, stable per name
	const nudge = (hash >> 7) % 12; // px, so edges do not line up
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
			data-density={density}
			data-carried={carry ? "" : undefined}
			className="clip-slot cursor-default select-none"
			style={{
				width: cardWidth(entry.kind, density),
				marginLeft: span(entry.kind) === 2 ? 0 : Math.round(nudge * GEOMETRY[density].scale),
				"--card-radius": `${RADIUS}px`,
				...(carry && { translate: `${carry.x}px ${carry.y}px`, "--sway": `${carry.sway}deg` }),
			} as React.CSSProperties}
		>
			<div className={cn("clip-card", fresh && "clip-fresh")} style={{ "--r": `${tilt}deg` } as React.CSSProperties}>
				<span aria-hidden className="clip-shade" />
				<span aria-hidden className="forge" data-state={writing ? "writing" : fresh ? "new" : undefined} />
				{isFolder && <FolderPeek entry={entry} base={base} />}
				<div
					className="card overflow-hidden"
					data-folder={isFolder || undefined}
					style={isFolder ? ({ "--card-tint": `var(--folder-${tone ?? toneIndex(entry.name)})` } as React.CSSProperties) : undefined}
				>
					{isFolder ? <FolderFace entry={entry} /> : <FileFace entry={entry} url={url} writing={writing} selected={selected} />}
				</div>
				<span aria-hidden className="clip-ring" />
				{/* Keyboard target. Clicks bubble to the slot (select); Enter opens, like an explorer. */}
				<button
					type="button"
					aria-label={isFolder ? `Folder ${entry.name}` : entry.name}
					aria-pressed={selected}
					aria-description={writing ? "being written" : fresh ? "new" : undefined}
					onKeyDown={(event) => {
						if (event.key === "Enter") {
							event.preventDefault();
							onOpen(entry);
						}
					}}
					className="absolute inset-0 z-[1] rounded-[var(--card-radius)] outline-offset-4"
				/>
				{fresh && !writing && (
					<span className="absolute -top-2.5 left-3 z-[3] -rotate-[4deg] rounded-full bg-ember px-2 py-[3px] font-mono text-[10.5px] leading-none font-bold tracking-wider text-ember-foreground shadow-md">NEW</span>
				)}
			</div>
		</div>
	);
}

/** Name (two lines, then shortened in the middle so the end stays readable) and the details line. */
function Caption({ entry, writing, selected, kind = true, detail }: { entry: DirEntry; writing?: boolean; selected?: boolean; kind?: boolean; detail?: string }) {
	const isFolder = entry.kind === "folder";
	const meta = isFolder ? `${entry.children ?? 0} ${entry.children === 1 ? "item" : "items"}` : [formatBytes(entry.size), detail, formatAgo(entry.mtimeMs)].filter(Boolean).join(" · ");
	return (
		<div className="min-w-0">
			<div className="flex items-start gap-1.5">
				<p
					className={cn("cap-name line-clamp-2 min-w-0 flex-1 text-[13px] leading-tight font-semibold [overflow-wrap:anywhere]", selected && "-mx-1 rounded-[5px] px-1", selected && (isFolder ? "bg-[var(--slate-deep)]" : "bg-tint text-[var(--on-tint)]"))}
					title={entry.name}
				>
					{middle(entry.name)}
				</p>
				{kind && !isFolder && <KindPill entry={entry} />}
			</div>
			<p className={cn("cap-meta mt-0.5 truncate font-mono text-[12px] leading-tight", isFolder ? "opacity-95" : "text-muted-foreground", !isFolder && !writing && "cap-detail")}>
				{writing ? (
					<span className="inline-flex items-center gap-1.5">
						<span aria-hidden className="size-1.5 animate-pulse rounded-full bg-ember" /> writing…
					</span>
				) : (
					meta
				)}
			</p>
		</div>
	);
}

/** Long names keep their start and their end (numbers, dates, the extension). */
function middle(name: string, max = 52): string {
	if (name.length <= max) return name;
	const keep = Math.floor((max - 1) / 2);
	return `${name.slice(0, keep)}…${name.slice(-keep)}`;
}

export function KindPill({ entry, glass = false }: { entry: DirEntry; glass?: boolean }) {
	const label = entry.ext ? entry.ext.toUpperCase().slice(0, 5) : entry.kind === "archive" ? "ZIP" : "FILE";
	return (
		<span aria-hidden className={cn("kind-pill shrink-0 rounded-full px-[7px] py-[3px] font-mono text-[9.5px] leading-none font-medium tracking-[0.09em] text-foreground/80", glass ? "glass-veil" : "bg-paper/90 ring-[0.5px] ring-foreground/10")}>
			{label}
		</span>
	);
}

/**
 * The folder's newest three entries as small papers standing up out of its top edge, behind the
 * card, as in a real folder. They fan when the pointer reaches for the folder and open further while
 * a file is held over it (CSS: .peek). Re-read whenever the folder's contents change.
 */
function FolderPeek({ entry, base }: { entry: DirEntry; base: string }) {
	const [ref, seen] = useInView<HTMLDivElement>();
	const [newest, setNewest] = React.useState<DirEntry[]>([]);
	React.useEffect(() => {
		if (!seen || !entry.children) return setNewest([]);
		let cancelled = false;
		api
			.listDir({ path: entry.path })
			.then((listing) => !cancelled && setNewest([...listing.entries].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 3)))
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [seen, entry.path, entry.children, entry.mtimeMs]);
	const tones = folderTones(newest.filter((e) => e.kind === "folder").map((e) => e.name));
	return (
		<div ref={ref} aria-hidden className="peek pointer-events-none absolute inset-x-0 bottom-full z-0 h-[64px] overflow-hidden">
			{newest.map((child, i) => (
				<span
					key={child.path}
					className="peek-paper absolute bottom-0 block h-[70px] w-[74px] overflow-hidden rounded-[8px] shadow-[0_1px_2px_rgb(0_0_0/0.18)]"
					style={{ "--i": i, "--tilt": `${(hashName(child.name) % 1200) / 100 - 6}deg`, left: [112, 68, 26][i], zIndex: 3 - i, background: child.kind === "folder" ? `var(--folder-${tones.get(child.name) ?? 0})` : "var(--paper)" } as React.CSSProperties}
				>
					<PeekContent entry={child} base={base} />
				</span>
			))}
		</div>
	);
}

function PeekContent({ entry, base }: { entry: DirEntry; base: string }) {
	const url = fileUrl(base, entry.path);
	if (entry.kind === "image") return <img src={url} alt="" loading="lazy" draggable={false} className="block size-full object-cover" />;
	if (entry.kind === "folder") return <FolderIcon className="m-1.5 size-3.5 text-[var(--on-slate)] opacity-80" />;
	if (entry.kind === "text") return <PeekText url={url} />;
	return <span className="m-1.5 block font-mono text-[8px] tracking-wider text-foreground/60">{entry.ext ? entry.ext.toUpperCase() : "FILE"}</span>;
}

function PeekText({ url }: { url: string }) {
	const [text, setText] = React.useState("");
	React.useEffect(() => {
		let cancelled = false;
		fetch(url, { headers: { Range: "bytes=0-399" } })
			.then((r) => r.text())
			.then((t) => !cancelled && setText(t.split("\n").slice(0, 8).join("\n")))
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [url]);
	return <span className="block p-1.5 font-mono text-[6px] leading-[1.35] whitespace-pre-wrap text-foreground/60">{text}</span>;
}

function FolderFace({ entry }: { entry: DirEntry }) {
	return (
		<div className="p-3 pt-4">
			<div className="flex h-12 items-center">
				<FolderIcon className="size-8 opacity-90" strokeWidth={1.4} />
			</div>
			<div className="mt-2">
				<Caption entry={entry} />
			</div>
		</div>
	);
}

/** A file's face, designed around its content inside a thin band of the card's own glass. */
function FileFace({ entry, url, writing, selected }: { entry: DirEntry; url: string; writing: boolean; selected: boolean }) {
	switch (entry.kind) {
		case "image":
		case "video":
		case "pdf":
		case "html":
			return <MediaFace entry={entry} url={url} writing={writing} selected={selected} />;
		case "text":
			return (
				<div className="m-[5px] flex flex-col gap-2.5 rounded-[15px] bg-paper p-3">
					<DocumentPreview entry={entry} url={url} />
					<div className="h-px bg-foreground/10" />
					<Caption entry={entry} writing={writing} selected={selected} kind={false} />
				</div>
			);
		case "audio":
			return <AudioFace entry={entry} url={url} writing={writing} selected={selected} />;
		default:
			return (
				<div className="p-3">
					<div className="flex h-16 items-center gap-2.5 rounded-[10px] bg-foreground/5 px-3 text-muted-foreground">
						{entry.kind === "archive" ? <FileArchiveIcon className="size-6 shrink-0" strokeWidth={1.4} /> : <FileIcon className="size-5 shrink-0" strokeWidth={1.4} />}
						<span className="truncate font-mono text-xs">{entry.ext ? `.${entry.ext}` : entry.kind === "archive" ? "archive" : "file"}</span>
					</div>
					<div className="mt-2">
						<Caption entry={entry} writing={writing} selected={selected} />
					</div>
				</div>
			);
	}
}

// ---- Pictures -------------------------------------------------------------------------------

/** The picture edge to edge at its own shape; the name and details on a glass bar over its lower edge. */
function MediaFace({ entry, url, writing, selected }: { entry: DirEntry; url: string; writing: boolean; selected: boolean }) {
	const density = React.useContext(DensityContext);
	const width = cardWidth(entry.kind, density) - 2 * RIM;
	const [duration, setDuration] = React.useState<number>();
	const [pages, setPages] = React.useState<number>();
	const detail = duration ? formatDuration(duration) : pages ? `${pages} ${pages === 1 ? "page" : "pages"}` : undefined;
	return (
		<div className="relative m-[5px] overflow-hidden rounded-[15px]">
			{entry.kind === "image" && <ImagePicture url={url} width={width} />}
			{entry.kind === "video" && <VideoPicture url={url} width={width} onDuration={setDuration} />}
			{entry.kind === "pdf" && <PdfPicture url={url} width={width} onPages={setPages} />}
			{entry.kind === "html" && <PagePicture entry={entry} url={url} width={width} />}
			<span className="absolute top-2 right-2">
				<KindPill entry={entry} glass />
			</span>
			<div className="glass-veil absolute inset-x-1.5 bottom-1.5 rounded-[11px] px-2.5 py-2">
				<Caption entry={entry} writing={writing} selected={selected} kind={false} detail={detail} />
			</div>
		</div>
	);
}

const pictureHeight = (width: number, ratio: number) => Math.round(width * Math.min(Math.max(ratio, 0.45), 1.3));

function ImagePicture({ url, width }: { url: string; width: number }) {
	const [ratio, setRatio] = React.useState(0.75);
	const [state, setState] = React.useState<"loading" | "ready" | "error">("loading");
	return (
		<div className={cn("bg-foreground/10", state === "loading" && "animate-pulse")} style={{ width, height: pictureHeight(width, ratio) }}>
			{state !== "error" && (
				<img
					src={url}
					alt=""
					loading="lazy"
					decoding="async"
					draggable={false}
					onLoad={(e) => {
						setRatio(e.currentTarget.naturalHeight / Math.max(e.currentTarget.naturalWidth, 1));
						setState("ready");
					}}
					onError={() => setState("error")}
					className="block size-full object-cover"
				/>
			)}
		</div>
	);
}

function VideoPicture({ url, width, onDuration }: { url: string; width: number; onDuration: (seconds: number) => void }) {
	const { media } = useCapabilities();
	const [ratio, setRatio] = React.useState(9 / 16);
	return (
		<div className="relative bg-ink/80" style={{ width, height: pictureHeight(width, ratio) }}>
			{media === true && (
				<video
					src={`${url}#t=0.1`}
					preload="metadata"
					muted
					playsInline
					onLoadedMetadata={(e) => {
						const v = e.currentTarget;
						if (v.videoWidth) setRatio(v.videoHeight / v.videoWidth);
						if (Number.isFinite(v.duration)) onDuration(v.duration);
					}}
					className="block size-full object-cover"
				/>
			)}
			<span className="absolute inset-x-0 top-0 bottom-14 grid place-items-center">
				<span className="glass-veil grid size-9 place-items-center rounded-full text-foreground">
					<PlayIcon className="size-4 translate-x-px" />
				</span>
			</span>
		</div>
	);
}

function PdfPicture({ url, width, onPages }: { url: string; width: number; onPages: (pages: number) => void }) {
	const [ref, seen] = useInView<HTMLDivElement>();
	const canvas = React.useRef<HTMLCanvasElement>(null);
	const [state, setState] = React.useState<"loading" | "ready" | "error">("loading");
	const [ratio, setRatio] = React.useState(1.3);

	React.useEffect(() => {
		if (!seen || !canvas.current) return;
		const target = canvas.current;
		const doc = openPdf(url);
		let cancelled = false;
		doc.promise
			.then(async (pdf) => {
				onPages(pdf.numPages);
				const page = await pdf.getPage(1);
				if (cancelled) return;
				const viewport = page.getViewport({ scale: 1 });
				setRatio(viewport.height / viewport.width);
				await renderPdfPage(page, target, width).promise;
				if (!cancelled) setState("ready");
			})
			.catch(() => !cancelled && setState("error"));
		return () => {
			cancelled = true;
			doc.destroy();
		};
	}, [seen, url, width, onPages]);

	return (
		<div ref={ref} className="relative overflow-hidden bg-white dark:brightness-90" style={{ width, height: pictureHeight(width, ratio) }}>
			<canvas ref={canvas} className={cn("block", state !== "ready" && "invisible")} />
			{state === "loading" && <div className="absolute inset-0 animate-pulse bg-muted" />}
		</div>
	);
}

/**
 * A web page from the folder, laid out at 720 CSS px and scaled into the card. It ignores the
 * pointer, so the card selects, drags and opens like any other; opening it shows the full page.
 * `sandbox` without allow-same-origin gives the page an opaque origin (no app, storage or
 * same-origin reads); the server also sends a sandboxing CSP.
 */
function PagePicture({ entry, url, width }: { entry: DirEntry; url: string; width: number }) {
	const [ref, seen] = useInView<HTMLDivElement>();
	const height = pictureHeight(width, 0.68);
	const scale = width / 720;
	return (
		<div ref={ref} className="relative overflow-hidden bg-white" style={{ width, height }}>
			{seen && (
				<iframe
					src={url}
					title={entry.name}
					sandbox="allow-scripts"
					tabIndex={-1}
					className="pointer-events-none absolute top-0 left-0 origin-top-left border-0"
					style={{ width: 720, height: height / scale, transform: `scale(${scale})` }}
				/>
			)}
		</div>
	);
}

// ---- Documents ------------------------------------------------------------------------------

const CODE = new Set(["py", "ts", "tsx", "js", "swift", "rs", "json", "csv", "sh", "yaml", "yml", "toml", "css"]);

/** A page: a short first line becomes its title (Markdown marks stripped), then the opening lines. */
function DocumentPreview({ entry, url }: { entry: DirEntry; url: string }) {
	const [ref, seen] = useInView<HTMLDivElement>();
	const [text, setText] = React.useState<string>();
	const code = CODE.has(entry.ext);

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

	const lines = (text ?? "").split("\n").filter((l) => l.trim().length > 0);
	const titled = !code && lines.length > 1 && lines[0]!.length <= 70;
	const title = titled ? lines[0]!.replace(/^[#\s]+/, "").trim() : "";
	const body = (titled ? lines.slice(1) : lines).slice(0, 10).join("\n");

	return (
		<div ref={ref} className="relative min-h-14 [mask-image:linear-gradient(to_bottom,#000_70%,rgb(0_0_0/0.15))]">
			<span className="absolute top-0 right-0">
				<KindPill entry={entry} />
			</span>
			{title && <p className="page-title line-clamp-2 pr-10 text-[14px] leading-tight font-semibold">{title}</p>}
			<p className={cn("page-body mt-1 whitespace-pre-wrap text-foreground/65 [overflow-wrap:anywhere]", code ? "font-mono text-[11px] leading-snug" : "text-[12px] leading-relaxed", title ? "line-clamp-6" : "line-clamp-8 pr-10")}>
				{text === undefined ? " " : body}
			</p>
		</div>
	);
}

// ---- Recordings -----------------------------------------------------------------------------

// Only one clip plays at a time.
let playing: HTMLAudioElement | null = null;

/** The recording's real waveform beside a play disc; the played part in ember. */
function AudioFace({ entry, url, writing, selected }: { entry: DirEntry; url: string; writing: boolean; selected: boolean }) {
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

	return (
		<div className="m-[5px] flex flex-col gap-2.5 rounded-[15px] bg-paper p-3">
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
			<div className="relative flex items-center gap-2.5">
				<button
					type="button"
					onClick={(e) => {
						e.stopPropagation();
						toggle();
					}}
					disabled={media !== true}
					title={media === false ? mediaHint : undefined}
					aria-label={on ? `Pause ${entry.name}` : `Play ${entry.name}`}
					className="relative z-[2] grid size-10 shrink-0 cursor-pointer place-items-center rounded-full bg-[var(--slate-deep)] text-[var(--on-slate)] transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
				>
					{on ? <PauseIcon className="size-4" /> : <PlayIcon className="size-4 translate-x-px" />}
				</button>
				<Waveform url={url} progress={duration ? time / duration : 0} />
				<span className="absolute -top-1 right-0">
					<KindPill entry={entry} />
				</span>
			</div>
			<Caption entry={entry} writing={writing} selected={selected} kind={false} detail={duration ? formatDuration(duration) : undefined} />
		</div>
	);
}

const peaksCache = new Map<string, number[]>();

/** 40 peaks of the recording, decoded once per file (files over 30 MB keep a flat line). */
export function Waveform({ url, progress }: { url: string; progress: number }) {
	const [ref, seen] = useInView<HTMLDivElement>();
	const [peaks, setPeaks] = React.useState<number[]>(() => peaksCache.get(url) ?? []);

	React.useEffect(() => {
		if (!seen || peaksCache.has(url)) return;
		let cancelled = false;
		(async () => {
			const head = await fetch(url, { method: "HEAD" }).catch(() => null);
			const size = Number(head?.headers.get("content-length") ?? 0);
			if (size > 30 * 1024 * 1024) return;
			const data = await (await fetch(url)).arrayBuffer();
			const context = new OfflineAudioContext(1, 1, 44100);
			const buffer = await context.decodeAudioData(data);
			const channel = buffer.getChannelData(0);
			const slice = Math.max(1, Math.floor(channel.length / 40));
			const raw = Array.from({ length: 40 }, (_, i) => {
				let peak = 0;
				for (let j = i * slice; j < Math.min(channel.length, (i + 1) * slice); j += 16) peak = Math.max(peak, Math.abs(channel[j]!));
				return peak;
			});
			const loudest = Math.max(...raw, 0);
			const next = loudest > 0 ? raw.map((p) => Math.max(0.08, p / loudest)) : raw;
			peaksCache.set(url, next);
			if (!cancelled) setPeaks(next);
		})().catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [seen, url]);

	const bars = peaks.length ? peaks : Array.from({ length: 40 }, () => 0.15);
	return (
		<div ref={ref} aria-hidden className="flex h-10 min-w-0 flex-1 items-center gap-[2px]">
			{bars.map((peak, i) => (
				<span key={i} className={cn("flex-1 rounded-full", (i + 0.5) / bars.length <= progress ? "bg-ember" : "bg-foreground/40")} style={{ height: `${Math.max(2 / 40, peak) * 100}%` }} />
			))}
		</div>
	);
}
