import { ArchiveIcon, ClipboardPasteIcon, CopyIcon, ExternalLinkIcon, FileIcon, FilePlusIcon, FolderInputIcon, FolderOpenIcon, FolderPlusIcon, LinkIcon, PackageOpenIcon, PencilIcon, RefreshCwIcon, ScissorsIcon, SquareDashedMousePointerIcon, Trash2Icon } from "lucide-react";
import {
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuShortcut,
	ContextMenuSub,
	ContextMenuSubContent,
	ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import type { DirEntry } from "../../../shared/files";

export interface MenuActions {
	open: (entry: DirEntry) => void;
	openWith: (entry: DirEntry) => void;
	reveal: (path: string) => void;
	cut: () => void;
	copy: () => void;
	paste: (destination: string) => void;
	rename: (entry: DirEntry) => void;
	moveTo: (destination: string) => void;
	compress: () => void;
	extract: (entry: DirEntry) => void;
	copyPath: (entry: DirEntry) => void;
	trash: () => void;
	newFile: () => void;
	newFolder: () => void;
	selectAll: () => void;
	refresh: () => void;
}

interface Props {
	/** The entry that was right-clicked, or null for the board background. */
	target: DirEntry | null;
	/** What the action applies to: the selection, which includes the target. */
	selection: DirEntry[];
	hasClipboard: boolean;
	/** Folders on screen that selected items can be moved into. */
	folders: DirEntry[];
	/** Folder on screen ("" is the root). */
	path: string;
	actions: MenuActions;
}

const isArchive = (e: DirEntry) => e.kind === "archive";

/** The one right-click menu: for an item (or several) it acts on the selection, otherwise on the folder. */
export function BoardMenuContent({ target, selection, hasClipboard, folders, path, actions }: Props) {
	if (!target) {
		return (
			<ContextMenuContent className="w-60">
				<ContextMenuItem onSelect={actions.newFile}>
					<FilePlusIcon /> New file…
				</ContextMenuItem>
				<ContextMenuItem onSelect={actions.newFolder}>
					<FolderPlusIcon /> New folder…
				</ContextMenuItem>
				<ContextMenuSeparator />
				<ContextMenuItem disabled={!hasClipboard} onSelect={() => actions.paste(path)}>
					<ClipboardPasteIcon /> Paste
					<ContextMenuShortcut>Ctrl+V</ContextMenuShortcut>
				</ContextMenuItem>
				<ContextMenuItem onSelect={actions.selectAll}>
					<SquareDashedMousePointerIcon /> Select all
					<ContextMenuShortcut>Ctrl+A</ContextMenuShortcut>
				</ContextMenuItem>
				<ContextMenuSeparator />
				<ContextMenuItem onSelect={actions.refresh}>
					<RefreshCwIcon /> Refresh
				</ContextMenuItem>
				<ContextMenuItem onSelect={() => actions.reveal(path)}>
					<FolderOpenIcon /> Show this folder in file manager
				</ContextMenuItem>
			</ContextMenuContent>
		);
	}

	const single = selection.length === 1 ? selection[0]! : null;
	const selectedPaths = new Set(selection.map((e) => e.path));
	const destinations = folders.filter((f) => !selectedPaths.has(f.path));
	const count = selection.length;

	return (
		<ContextMenuContent className="w-64">
			{single && (
				<ContextMenuItem onSelect={() => actions.open(single)}>
					{single.kind === "folder" ? <FolderOpenIcon /> : <FileIcon />} {single.kind === "folder" ? "Open folder" : "Open"}
					<ContextMenuShortcut>Enter</ContextMenuShortcut>
				</ContextMenuItem>
			)}
			{single && single.kind !== "folder" && (
				<ContextMenuItem onSelect={() => actions.openWith(single)}>
					<ExternalLinkIcon /> Open with default app
				</ContextMenuItem>
			)}
			{single && (
				<ContextMenuItem onSelect={() => actions.reveal(single.path)}>
					<FolderOpenIcon /> Show in file manager
				</ContextMenuItem>
			)}
			{single && <ContextMenuSeparator />}

			<ContextMenuItem onSelect={actions.cut}>
				<ScissorsIcon /> Cut
				<ContextMenuShortcut>Ctrl+X</ContextMenuShortcut>
			</ContextMenuItem>
			<ContextMenuItem onSelect={actions.copy}>
				<CopyIcon /> Copy
				<ContextMenuShortcut>Ctrl+C</ContextMenuShortcut>
			</ContextMenuItem>
			{single?.kind === "folder" && (
				<ContextMenuItem disabled={!hasClipboard} onSelect={() => actions.paste(single.path)}>
					<ClipboardPasteIcon /> Paste into folder
					<ContextMenuShortcut>Ctrl+V</ContextMenuShortcut>
				</ContextMenuItem>
			)}
			{single && (
				<ContextMenuItem onSelect={() => actions.rename(single)}>
					<PencilIcon /> Rename…
					<ContextMenuShortcut>F2</ContextMenuShortcut>
				</ContextMenuItem>
			)}
			<ContextMenuSub>
				<ContextMenuSubTrigger>
					<FolderInputIcon /> Move to
				</ContextMenuSubTrigger>
				<ContextMenuSubContent className="max-h-72 w-56 overflow-y-auto">
					{path !== "" && <ContextMenuItem onSelect={() => actions.moveTo(path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "")}>Parent folder</ContextMenuItem>}
					{destinations.map((f) => (
						<ContextMenuItem key={f.path} onSelect={() => actions.moveTo(f.path)}>
							<span className="truncate">{f.name}</span>
						</ContextMenuItem>
					))}
					{path === "" && destinations.length === 0 && <ContextMenuItem disabled>No other folders here</ContextMenuItem>}
				</ContextMenuSubContent>
			</ContextMenuSub>
			<ContextMenuSeparator />

			<ContextMenuItem onSelect={actions.compress}>
				<ArchiveIcon /> Compress to .zip…
			</ContextMenuItem>
			{single && isArchive(single) && (
				<ContextMenuItem onSelect={() => actions.extract(single)}>
					<PackageOpenIcon /> Extract
				</ContextMenuItem>
			)}
			{single && (
				<ContextMenuItem onSelect={() => actions.copyPath(single)}>
					<LinkIcon /> Copy path
				</ContextMenuItem>
			)}
			<ContextMenuSeparator />
			<ContextMenuItem variant="destructive" onSelect={actions.trash}>
				<Trash2Icon /> Move {count > 1 ? `${count} items ` : ""}to trash
				<ContextMenuShortcut>Del</ContextMenuShortcut>
			</ContextMenuItem>
		</ContextMenuContent>
	);
}
