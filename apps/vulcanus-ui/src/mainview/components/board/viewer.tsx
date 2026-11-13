import * as React from "react";
import { ChevronLeftIcon, ChevronRightIcon, ExternalLinkIcon, FileIcon, PauseIcon, PlayIcon, XIcon } from "lucide-react";
import type { DirEntry } from "../../../shared/files";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockContent, CodeBlockLine } from "@/components/ui/code-block";
import { useHighlightedCode } from "@/hooks/use-highlighted-code";
import { useInView } from "@/hooks/use-in-view";
import { useCapabilities } from "@/lib/capabilities";
import { fileUrl, formatBytes, formatDuration } from "@/lib/files";
import { paperMask } from "@/lib/paper";
import { openPdf, renderPdfPage, type PdfDocument } from "@/lib/pdf";
import { api } from "@/lib/rpc";
import { cn } from "@/lib/utils";

interface ViewerProps {
	entry: DirEntry;
	base: string;
	/** Files that can be stepped through with the arrow keys. */
	siblings: DirEntry[];
	onClose: () => void;
	onStep: (entry: DirEntry) => void;
}

export function Viewer({ entry, base, siblings, onClose, onStep }: ViewerProps) {
	const url = fileUrl(base, entry.path);
	const index = siblings.findIndex((e) => e.path === entry.path);
	const step = React.useCallback(
		(delta: number) => {
			if (siblings.length < 2) return;
			onStep(siblings[(index + delta + siblings.length) % siblings.length]!);
		},
		[index, onStep, siblings],
	);

	React.useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			const typing = event.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) && (event.target as HTMLInputElement).type !== "range";
			if (event.key === "Escape") onClose();
			else if (!typing && event.key === "ArrowRight") step(1);
			else if (!typing && event.key === "ArrowLeft") step(-1);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose, step]);

	return (
		<section aria-label={`Viewing ${entry.name}`} className="absolute inset-3 z-20 flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-[0_24px_60px_-12px_oklch(0.2_0.05_255/0.5)] 2xl:inset-6">
			<header className="flex items-center gap-2 border-b px-3 py-2">
				<div className="min-w-0 flex-1">
					<h2 className="truncate text-sm font-medium" title={entry.path}>
						{entry.name}
					</h2>
					<p className="truncate font-mono text-[11px] text-muted-foreground">
						{entry.path.includes("/") ? `${entry.path.slice(0, entry.path.lastIndexOf("/"))} · ` : ""}
						{formatBytes(entry.size)}
					</p>
				</div>
				{siblings.length > 1 && (
					<>
						<Button variant="ghost" size="icon-sm" onClick={() => step(-1)} aria-label="Previous file">
							<ChevronLeftIcon />
						</Button>
						<span className="font-mono text-[11px] text-muted-foreground tabular-nums" aria-label={`File ${index + 1} of ${siblings.length}`}>
							{index + 1} of {siblings.length} files
						</span>
						<Button variant="ghost" size="icon-sm" onClick={() => step(1)} aria-label="Next file">
							<ChevronRightIcon />
						</Button>
					</>
				)}
				<Button variant="ghost" size="sm" onClick={() => void api.openPath({ path: entry.path })}>
					<ExternalLinkIcon /> Open with…
				</Button>
				<Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close viewer">
					<XIcon />
				</Button>
			</header>
			<div className="min-h-0 flex-1 overflow-auto">
				<Content key={entry.path} entry={entry} url={url} />
			</div>
		</section>
	);
}

function Content({ entry, url }: { entry: DirEntry; url: string }) {
	switch (entry.kind) {
		case "image":
			return <ImageView url={url} name={entry.name} />;
		case "audio":
			return <MediaGate entry={entry}>{() => <AudioView url={url} />}</MediaGate>;
		case "video":
			return (
				<MediaGate entry={entry}>
					{() => (
						<div className="grid h-full place-items-center bg-ink/90 p-4">
							<video src={url} controls autoPlay className="max-h-full max-w-full" />
						</div>
					)}
				</MediaGate>
			);
		case "pdf":
			return <PdfView url={url} />;
		case "html":
			return <HtmlView url={url} name={entry.name} />;
		case "text":
			return <TextView url={url} entry={entry} />;
		default:
			return (
				<div className="grid h-full place-items-center p-8 text-center">
					<div className="flex max-w-xs flex-col items-center gap-3 text-muted-foreground">
						<FileIcon className="size-10" strokeWidth={1.2} />
						<p className="text-sm">No preview for {entry.ext ? `.${entry.ext}` : "this"} files.</p>
						<Button variant="secondary" size="sm" onClick={() => void api.openPath({ path: entry.path })}>
							<ExternalLinkIcon /> Open with system app
						</Button>
					</div>
				</div>
			);
	}
}

/** Renders media only where playback works; otherwise says why and offers the system player. */
function MediaGate({ entry, children }: { entry: DirEntry; children: () => React.ReactNode }) {
	const { media, mediaHint } = useCapabilities();
	if (media === true) return <>{children()}</>;
	return (
		<div className="grid h-full place-items-center p-8 text-center">
			<div className="flex max-w-sm flex-col items-center gap-3 text-muted-foreground">
				<FileIcon className="size-10" strokeWidth={1.2} />
				<p className="text-sm">{media === null ? "Checking playback support…" : (mediaHint ?? "This webview can't play media.")}</p>
				<Button variant="secondary" size="sm" onClick={() => void api.openPath({ path: entry.path })}>
					<ExternalLinkIcon /> Open with system player
				</Button>
			</div>
		</div>
	);
}

function ImageView({ url, name }: { url: string; name: string }) {
	const [actual, setActual] = React.useState(false);
	return (
		<div className={cn("grid min-h-full p-4", actual ? "place-items-start" : "h-full place-items-center")}>
			<img
				src={url}
				alt={name}
				onClick={() => setActual((v) => !v)}
				title={actual ? "Fit to window" : "Show actual size"}
				className={cn("bg-muted", actual ? "max-w-none cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in object-contain")}
			/>
		</div>
	);
}

const SPEEDS = [1, 1.25, 1.5, 2, 0.75];

function AudioView({ url }: { url: string }) {
	const audio = React.useRef<HTMLAudioElement>(null);
	const [on, setOn] = React.useState(false);
	const [time, setTime] = React.useState(0);
	const [duration, setDuration] = React.useState(0);
	const [speed, setSpeed] = React.useState(1);

	return (
		<div className="grid h-full place-items-center bg-[var(--slate)]/15 p-8">
			<div className="clip relative w-full max-w-md px-8 py-9" style={{ "--paper-mask": paperMask(3), "--r": "-0.6deg" } as React.CSSProperties}>
				<span aria-hidden className="paper absolute -inset-3" />
				<audio
					ref={audio}
					src={url}
					autoPlay
					preload="auto"
					onPlay={() => setOn(true)}
					onPause={() => setOn(false)}
					onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
					onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
				/>
				<div className="relative flex items-center gap-4">
					<button
						type="button"
						onClick={() => (audio.current?.paused ? void audio.current.play() : audio.current?.pause())}
						aria-label={on ? "Pause" : "Play"}
						className="grid size-14 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition-transform hover:scale-105 active:scale-95"
					>
						{on ? <PauseIcon className="size-6" /> : <PlayIcon className="size-6 translate-x-0.5" />}
					</button>
					<div className="min-w-0 flex-1">
						<input
							type="range"
							min={0}
							max={duration || 0}
							step={0.1}
							value={time}
							aria-label="Seek"
							onChange={(e) => {
								if (audio.current) audio.current.currentTime = Number(e.target.value);
							}}
							className="w-full"
						/>
						<div className="mt-1 flex items-center justify-between font-mono text-xs text-muted-foreground">
							<span>
								{formatDuration(time)} / {formatDuration(duration)}
							</span>
							<button
								type="button"
								onClick={() => {
									const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!;
									setSpeed(next);
									if (audio.current) audio.current.playbackRate = next;
								}}
								className="rounded border px-2 py-0.5 text-foreground hover:bg-muted"
								aria-label={`Playback speed ${speed}×, change`}
							>
								{speed}×
							</button>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

function HtmlView({ url, name }: { url: string; name: string }) {
	return (
		<div className="h-full bg-white">
			{/* Sandboxed like the board preview: opaque origin, scripts on, no same-origin or network. */}
			<iframe src={url} title={name} sandbox="allow-scripts" className="size-full border-0" />
		</div>
	);
}

function PdfView({ url }: { url: string }) {
	const [doc, setDoc] = React.useState<PdfDocument>();
	const [error, setError] = React.useState(false);
	const box = React.useRef<HTMLDivElement>(null);
	const [width, setWidth] = React.useState(720);

	React.useEffect(() => {
		const task = openPdf(url);
		let cancelled = false;
		task.promise.then((d) => !cancelled && setDoc(d)).catch(() => !cancelled && setError(true));
		return () => {
			cancelled = true;
			task.destroy();
		};
	}, [url]);

	React.useEffect(() => {
		const el = box.current;
		if (!el) return;
		const observer = new ResizeObserver(() => setWidth(Math.max(280, Math.min(el.clientWidth - 32, 900))));
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	return (
		<div ref={box} className="min-h-full bg-muted/50 p-4 dark:[&_canvas]:brightness-90">
			{error && <p className="p-8 text-center text-sm text-destructive">This PDF could not be read.</p>}
			{!doc && !error && <div className="mx-auto h-96 animate-pulse bg-muted" style={{ width }} />}
			<div className="flex flex-col items-center gap-4">
				{doc && Array.from({ length: doc.numPages }, (_, i) => <PdfPageView key={i} doc={doc} pageNumber={i + 1} width={width} />)}
			</div>
		</div>
	);
}

function PdfPageView({ doc, pageNumber, width }: { doc: PdfDocument; pageNumber: number; width: number }) {
	const [ref, seen] = useInView<HTMLDivElement>("600px");
	const canvas = React.useRef<HTMLCanvasElement>(null);
	const [ratio, setRatio] = React.useState(1.35);

	React.useEffect(() => {
		if (!seen || !canvas.current) return;
		const target = canvas.current;
		let task: ReturnType<typeof renderPdfPage> | undefined;
		let cancelled = false;
		void doc.getPage(pageNumber).then((page) => {
			if (cancelled) return;
			const view = page.getViewport({ scale: 1 });
			setRatio(view.height / view.width);
			task = renderPdfPage(page, target, width);
			task.promise.catch(() => {});
		});
		return () => {
			cancelled = true;
			task?.cancel();
		};
	}, [seen, doc, pageNumber, width]);

	return (
		<div ref={ref} className="bg-white shadow-sm" style={{ width, minHeight: width * ratio }} aria-label={`Page ${pageNumber}`}>
			<canvas ref={canvas} className="block" />
		</div>
	);
}

const MAX_TEXT_BYTES = 1_000_000;

function TextView({ url, entry }: { url: string; entry: DirEntry }) {
	const [text, setText] = React.useState<string>();
	const [error, setError] = React.useState(false);

	React.useEffect(() => {
		let cancelled = false;
		fetch(url, { headers: { Range: `bytes=0-${MAX_TEXT_BYTES - 1}` } })
			.then((r) => r.text())
			.then((t) => !cancelled && setText(t))
			.catch(() => !cancelled && setError(true));
		return () => {
			cancelled = true;
		};
	}, [url]);

	if (error) return <p className="p-8 text-center text-sm text-destructive">This file could not be read.</p>;
	if (text === undefined) return <div className="m-4 h-40 animate-pulse rounded bg-muted" />;
	const truncated = entry.size > MAX_TEXT_BYTES;

	return (
		<div className="p-4">
			{entry.ext === "md" || entry.ext === "markdown" ? (
				<div className="mx-auto max-w-2xl"><Markdown>{text}</Markdown></div>
			) : entry.ext === "txt" ? (
				<div className="whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]">{text}</div>
			) : (
				<Highlighted code={text} language={entry.ext || "text"} />
			)}
			{truncated && <p className="mt-3 text-center font-mono text-xs text-muted-foreground">Showing the first {formatBytes(MAX_TEXT_BYTES)}.</p>}
		</div>
	);
}

function Highlighted({ code, language }: { code: string; language: string }) {
	const [ref, seen] = useInView<HTMLDivElement>("200px");
	// Highlighting a very long file is slow; plain text past this size.
	const lines = useHighlightedCode(seen && code.length < 150_000 ? code : "", language);
	const plain = code.length >= 150_000;
	return (
		<div ref={ref}>
			<CodeBlock>
				<CodeBlockContent lineNumbers className="text-[12.5px]">
					{(plain || !seen ? code.split("\n") : lines).map((line, i) => (
						<CodeBlockLine key={i}>{line}</CodeBlockLine>
					))}
				</CodeBlockContent>
			</CodeBlock>
		</div>
	);
}
