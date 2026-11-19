import * as React from "react";
import { errorMessage } from "../../shared/errors";
import type { FsResult } from "../../shared/files";
import type { DirectoryState } from "@/hooks/use-directory";
import type { Toaster } from "@/hooks/use-toasts";
import { api } from "@/lib/rpc";

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const leaf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * File operations as the board uses them: each calls the Rust host, reports success or the exact
 * reason for failure, refreshes the folder, and returns the resulting paths (or null on failure).
 */
export function useFileOps(dir: DirectoryState, toast: Toaster) {
	const { quiet, refresh } = dir;

	return React.useMemo(() => {
		async function run<T>(call: () => Promise<FsResult<T>>, paths: (value: T) => string[], message: (value: T) => string | null, onError: (message: string) => void = toast.error): Promise<T | null> {
			try {
				const result = await call();
				if (!result.ok) {
					onError(result.error);
					return null;
				}
				quiet(paths(result.value));
				await refresh();
				const text = message(result.value);
				if (text) toast.info(text);
				return result.value;
			} catch (error) {
				onError(errorMessage(error));
				return null;
			}
		}

		return {
			createFolder: (parent: string, name: string, onError?: (m: string) => void) => run(() => api.fsCreateFolder({ parent, name }), (p) => [p], (p) => `Created folder “${leaf(p)}”`, onError),
			createFile: (parent: string, name: string, onError?: (m: string) => void) => run(() => api.fsCreateFile({ parent, name }), (p) => [p], (p) => `Created “${leaf(p)}”`, onError),
			rename: (path: string, name: string, onError?: (m: string) => void) => run(() => api.fsRename({ path, name }), (p) => [p], () => null, onError),
			move: (paths: string[], dest: string) =>
				run(() => api.fsMove({ paths, dest }), (p) => p, (p) => `Moved ${p.length} ${plural(p.length, "item", "items")}${dest ? ` to “${leaf(dest)}”` : " to the top folder"}`),
			copy: (paths: string[], dest: string) => run(() => api.fsCopy({ paths, dest }), (p) => p, (p) => `Copied ${p.length} ${plural(p.length, "item", "items")}`),
			// Resolves to the trashed paths on success (null on failure), so callers can tell the two apart.
			trash: (paths: string[]) =>
				run(
					() => api.fsTrash({ paths }).then((r): FsResult<string[]> => (r.ok ? { ok: true, value: paths } : r)),
					() => [],
					() => `Moved ${paths.length} ${plural(paths.length, "item", "items")} to the trash`,
				),
			compress: (paths: string[], name: string, onError?: (m: string) => void) => run(() => api.fsCompress({ paths, name }), (p) => [p], (p) => `Created “${leaf(p)}”`, onError),
			extract: (path: string) => run(() => api.fsExtract({ path }), (p) => [p], (p) => `Extracted to “${leaf(p)}”`),
			reveal: (path: string) => api.fsReveal({ path }),
		};
	}, [quiet, refresh, toast]);
}
