import { FileArchiveIcon, FileCodeIcon, FileIcon, FileTextIcon, FilmIcon, FolderIcon, GlobeIcon, ImageIcon, AudioLinesIcon, XIcon } from "lucide-react";

const ICONS: [RegExp, typeof FileIcon][] = [
	[/\.(png|jpe?g|gif|webp|heic|tiff?|bmp|svg)$/i, ImageIcon],
	[/\.(mp4|mov|m4v|webm|mkv|avi)$/i, FilmIcon],
	[/\.(wav|mp3|m4a|aiff?|flac|ogg|opus|aac)$/i, AudioLinesIcon],
	[/\.(pdf)$/i, FileTextIcon],
	[/\.(html?)$/i, GlobeIcon],
	[/\.(zip|tar|gz|tgz|bz2|xz|7z|rar|zst)$/i, FileArchiveIcon],
	[/\.(txt|md|markdown|csv|json|py|ts|tsx|js|rs|swift|sh|ya?ml|toml|css)$/i, FileCodeIcon],
];

const leaf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const iconFor = (name: string) => (name.includes(".") ? (ICONS.find(([re]) => re.test(name))?.[1] ?? FileIcon) : FolderIcon);

/** A file the message refers to: its kind's icon and its name on a small capsule. */
export function FileChip({ path, onRemove }: { path: string; onRemove?: () => void }) {
	const name = leaf(path);
	const Icon = iconFor(name);
	return (
		<span title={path} className="inline-flex max-w-[200px] items-center gap-1.5 rounded-full bg-tint/12 px-2 py-1 text-[11.5px] leading-none font-medium">
			<Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
			<span className="truncate">{name}</span>
			{onRemove && (
				<button type="button" onClick={onRemove} aria-label={`Don't attach ${name}`} className="-mr-0.5 grid size-3.5 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground">
					<XIcon className="size-2.5" />
				</button>
			)}
		</span>
	);
}

/** The files a message carries; more than `limit` collapse into "+ n more". */
export function FileChips({ paths, onRemove, limit = 6 }: { paths: readonly string[]; onRemove?: (path: string) => void; limit?: number }) {
	return (
		<span className="flex flex-wrap gap-1.5">
			{paths.slice(0, limit).map((path) => (
				<FileChip key={path} path={path} onRemove={onRemove && (() => onRemove(path))} />
			))}
			{paths.length > limit && (
				<span className="px-1.5 py-1 text-[11.5px] text-muted-foreground" title={paths.slice(limit).join("\n")}>
					+ {paths.length - limit} more
				</span>
			)}
		</span>
	);
}
