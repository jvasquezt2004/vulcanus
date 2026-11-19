import * as React from "react";
import { errorMessage } from "../../shared/errors";
import type { DirListing } from "../../shared/files";
import { api, onDirChanged } from "@/lib/rpc";

/** How long after its last change a file still counts as being written. */
const WRITING_WINDOW = 2500;

export interface DirectoryState {
	/** Folder on the board, relative to the working folder ("" is the root). */
	path: string;
	listing: DirListing | null;
	loading: boolean;
	error?: string;
	/** Paths that appeared after the folder was first shown: the agent's new files. */
	fresh: ReadonlySet<string>;
	/** Files changed within the last moments: still being written (the forge light breathes). */
	writing: ReadonlySet<string>;
	/** Where files are served from, once known. */
	base: string | null;
	enter: (path: string) => void;
	refresh: () => Promise<void>;
	/** Marks paths the person just created so they are not flagged as the agent's new files. */
	quiet: (paths: string[]) => void;
	/** Clears a file's "new" mark once the person has looked at it. */
	acknowledge: (path: string) => void;
}

/**
 * The working folder as the board sees it: the folder on screen, kept live by the native
 * watcher, with a record of which entries are new since the folder was first shown.
 */
export function useDirectory(cwd: string | null): DirectoryState {
	const [path, setPath] = React.useState("");
	const [listing, setListing] = React.useState<DirListing | null>(null);
	const [loading, setLoading] = React.useState(false);
	const [error, setError] = React.useState<string>();
	const [fresh, setFresh] = React.useState<ReadonlySet<string>>(new Set());
	const [base, setBase] = React.useState<string | null>(null);
	const [writing, setWriting] = React.useState<ReadonlySet<string>>(new Set());
	const seen = React.useRef(new Map<string, Set<string>>());
	const quietUntil = React.useRef(new Map<string, number>());
	const current = React.useRef({ cwd, path });
	current.current = { cwd, path };

	React.useEffect(() => {
		void api.fileServer({}).then((info) => setBase(info.base));
	}, []);

	// A different working folder starts from its root with a clean slate.
	React.useEffect(() => {
		setPath("");
		setListing(null);
		setError(undefined);
		setFresh(new Set());
		seen.current.clear();
	}, [cwd]);

	const load = React.useCallback(async (target: string) => {
		if (!current.current.cwd) return;
		try {
			const next = await api.listDir({ path: target });
			if (current.current.path !== target) return; // navigated away while loading
			const names = new Set(next.entries.map((e) => e.path));
			const known = seen.current.get(target);
			if (known) {
				const now = Date.now();
				const added = next.entries.filter((e) => !known.has(e.path) && (quietUntil.current.get(e.path) ?? 0) < now).map((e) => e.path);
				if (added.length > 0) setFresh((prev) => new Set([...prev, ...added]));
			}
			seen.current.set(target, names);
			setListing(next);
			setError(undefined);
		} catch (e) {
			if (current.current.path !== target) return;
			setError(errorMessage(e));
		} finally {
			setLoading(false);
		}
	}, []);

	React.useEffect(() => {
		if (!cwd) return;
		setLoading(true);
		void load(path);
		void api.watchDir({ path });
	}, [cwd, path, load]);

	React.useEffect(() => onDirChanged((changed) => changed === current.current.path && void load(changed)), [load]);

	// A file modified within the writing window is still being written; recheck once the newest settles.
	React.useEffect(() => {
		if (!listing) return setWriting(new Set());
		let timer: ReturnType<typeof setTimeout> | undefined;
		const update = () => {
			const now = Date.now();
			const current = listing.entries.filter((e) => e.kind !== "folder" && now - e.mtimeMs < WRITING_WINDOW && (quietUntil.current.get(e.path) ?? 0) < now);
			setWriting((prev) => {
				const next = new Set(current.map((e) => e.path));
				return next.size === prev.size && [...next].every((p) => prev.has(p)) ? prev : next;
			});
			const newest = Math.max(0, ...current.map((e) => e.mtimeMs));
			if (newest) timer = setTimeout(update, WRITING_WINDOW - (now - newest) + 50);
		};
		update();
		return () => clearTimeout(timer);
	}, [listing]);

	return {
		path,
		listing,
		loading,
		error,
		fresh,
		writing,
		base,
		enter: (next) => setPath(next),
		refresh: () => load(current.current.path),
		quiet: (paths) => paths.forEach((p) => quietUntil.current.set(p, Date.now() + 5000)),
		acknowledge: (p) =>
			setFresh((prev) => {
				if (!prev.has(p)) return prev;
				const next = new Set(prev);
				next.delete(p);
				return next;
			}),
	};
}
