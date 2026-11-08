import * as React from "react";
import type { DirEntry } from "../../shared/files";
import type { MenuActions } from "@/components/board/board-menu";
import type { NameDialogSpec } from "@/components/board/name-dialog";
import type { DirectoryState } from "@/hooks/use-directory";
import type { useFileOps } from "@/hooks/use-file-ops";
import type { Selection } from "@/hooks/use-selection";
import type { Toaster } from "@/hooks/use-toasts";
import { api } from "@/lib/rpc";

const NEW_FILE_EXTENSIONS = [".txt", ".md", ".json", ".py", ".ts", ".html", ".css", ".csv"];

type Clipboard = { mode: "cut" | "copy"; paths: string[] };

/**
 * Explorer commands for the board: the board's own clipboard (cut/copy/paste), the name
 * dialog for create/rename/compress, and the actions behind the context menu and shortcuts.
 * Commands act on the current selection and select what they produce.
 */
export function useBoardActions({
	dir,
	cwd,
	entries,
	selection,
	ops,
	toaster,
	open,
}: {
	dir: DirectoryState;
	cwd: string | null;
	entries: DirEntry[];
	selection: Selection;
	ops: ReturnType<typeof useFileOps>;
	toaster: Toaster;
	open: (entry: DirEntry) => void;
}) {
	const { path } = dir;
	const [clipboard, setClipboard] = React.useState<Clipboard | null>(null);
	const [dialog, setDialog] = React.useState<NameDialogSpec | null>(null);
	React.useEffect(() => setClipboard(null), [cwd]);

	const selected = React.useMemo(() => entries.filter((e) => selection.selected.has(e.path)), [entries, selection.selected]);
	const selectedPaths = selected.map((e) => e.path);
	const withSelection = (fn: (paths: string[]) => void) => () => {
		if (selectedPaths.length > 0) fn(selectedPaths);
	};

	const paste = async (dest: string) => {
		if (!clipboard) return;
		const result = clipboard.mode === "cut" ? await ops.move(clipboard.paths, dest) : await ops.copy(clipboard.paths, dest);
		if (!result) return;
		if (clipboard.mode === "cut") setClipboard(null);
		if (dest === path) selection.set(result);
	};

	/** Opens the name dialog; `run` creates the thing and returns what to select. */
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
		cut: withSelection((paths) => setClipboard({ mode: "cut", paths })),
		copy: withSelection((paths) => setClipboard({ mode: "copy", paths })),
		paste: (dest) => void paste(dest),
		rename: (entry) => askName({ title: "Rename", label: "New name", initial: entry.name, submit: "Rename" }, (name, onError) => ops.rename(entry.path, name, onError)),
		moveTo: (dest) => withSelection((paths) => void ops.move(paths, dest))(),
		compress: withSelection((paths) =>
			askName(
				{
					title: "Compress",
					description: `${paths.length} ${paths.length === 1 ? "item" : "items"} into a zip archive, next to the original.`,
					label: "Archive name",
					initial: selected.length === 1 ? selected[0]!.name.replace(/\.[^.]+$/, "") : "Archive",
					suffix: ".zip",
					submit: "Compress",
				},
				(name, onError) => ops.compress(paths, name, onError),
			),
		),
		extract: (entry) => void ops.extract(entry.path).then((result) => result && selection.set([result])),
		copyPath: (entry) => {
			navigator.clipboard.writeText(`${cwd}/${entry.path}`).then(
				() => toaster.info("Path copied"),
				() => toaster.error("Couldn't copy the path."),
			);
		},
		trash: withSelection((paths) => void ops.trash(paths)),
		newFile: () =>
			askName(
				{ title: "New file", description: `In ${path ? `“${path}”` : "the top folder"}. Add any extension.`, label: "File name", initial: "untitled.txt", submit: "Create", extensions: NEW_FILE_EXTENSIONS },
				(name, onError) => ops.createFile(path, name, onError),
			),
		newFolder: () => askName({ title: "New folder", label: "Folder name", initial: "New folder", submit: "Create" }, (name, onError) => ops.createFolder(path, name, onError)),
		selectAll: selection.selectAll,
		refresh: () => void dir.refresh(),
	};

	return {
		actions,
		/** Selected entries, in board order. */
		selected,
		clipboard,
		dialog,
		closeDialog: () => setDialog(null),
	};
}
