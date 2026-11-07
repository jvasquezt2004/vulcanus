import { existsSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs";
import { cp, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DirEntry, DirListing, FileServerInfo } from "../../shared/files";
import { extensionOf, kindOf, mimeOf } from "./kinds";
import { nameProblem, splitName, uniqueName } from "./names";

const MAX_ENTRIES = 400;

/**
 * The folder the agent works in, exposed to the webview: directory listings, change
 * notifications and a localhost file server. Nothing outside the root is ever reachable.
 */
export class Workspace {
	private root: string | null = null;
	private realRoot: string | null = null;
	private server: ReturnType<typeof Bun.serve> | null = null;
	private readonly token = crypto.randomUUID().replaceAll("-", "");
	private watcher: FSWatcher | null = null;
	private watchTimer: ReturnType<typeof setTimeout> | undefined;

	/**
	 * @param onChange called (debounced) when the watched folder changes
	 * @param trash moves an absolute path to the system trash (injected so tests can fake it)
	 */
	constructor(
		private readonly onChange: (path: string) => void,
		private readonly trash: (absolute: string) => Promise<void> | void = () => {
			throw new Error("Moving to the trash is not available.");
		},
	) {}

	setRoot(root: string | null) {
		this.unwatch();
		this.root = root && existsSync(root) ? resolve(root) : null;
		try {
			this.realRoot = this.root ? realpathSync(this.root) : null;
		} catch {
			this.realRoot = null;
		}
	}

	/** Resolves a root-relative path to an absolute one, refusing anything that escapes the root. */
	private resolveInside(rel: string): string | null {
		if (!this.root || !this.realRoot) return null;
		if (isAbsolute(rel)) return null;
		const target = resolve(this.root, rel);
		if (target !== this.root && !target.startsWith(this.root + sep)) return null;
		try {
			// Follow symlinks: a link inside the root that points outside must not be readable.
			const real = realpathSync(target);
			if (real !== this.realRoot && !real.startsWith(this.realRoot + sep)) return null;
		} catch {
			return null;
		}
		return target;
	}

	async list(rel: string): Promise<DirListing> {
		const dir = this.resolveInside(rel);
		if (!dir) throw new Error("Folder is outside the working folder or does not exist");
		const dirents = await readdir(dir, { withFileTypes: true });
		const visible = dirents.filter((d) => !d.name.startsWith("."));
		const truncated = visible.length > MAX_ENTRIES;

		const entries = await Promise.all(
			visible.slice(0, MAX_ENTRIES).map(async (d): Promise<DirEntry | null> => {
				try {
					const full = join(dir, d.name);
					const info = await stat(full); // follows links, so a link to a folder reads as a folder
					const isDir = info.isDirectory();
					const entry: DirEntry = {
						name: d.name,
						path: relative(this.root!, full).split(sep).join("/"),
						kind: kindOf(d.name, isDir),
						ext: isDir ? "" : extensionOf(d.name),
						size: isDir ? 0 : info.size,
						mtimeMs: info.mtimeMs,
					};
					if (isDir) entry.children = (await readdir(full).catch(() => [])).filter((n) => !n.startsWith(".")).length;
					return entry;
				} catch {
					return null; // broken link or vanished mid-listing
				}
			}),
		);
		return { path: rel, entries: entries.filter((e): e is DirEntry => e !== null), truncated };
	}

	/** Watches one folder (the one on screen); replaces any earlier watch. */
	watchDir(rel: string) {
		this.unwatch();
		const dir = this.resolveInside(rel);
		if (!dir) return;
		try {
			this.watcher = watch(dir, { persistent: false }, () => {
				clearTimeout(this.watchTimer);
				this.watchTimer = setTimeout(() => this.onChange(rel), 150);
			});
			this.watcher.on("error", () => this.unwatch());
		} catch {
			this.watcher = null;
		}
	}

	unwatch() {
		clearTimeout(this.watchTimer);
		this.watcher?.close();
		this.watcher = null;
	}

	fileServer(): FileServerInfo {
		this.server ??= Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: (req) => this.serve(req),
		});
		return { base: `http://127.0.0.1:${this.server.port}/${this.token}` };
	}

	private serve(req: Request): Response {
		const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Range", "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length" };
		if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
		if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: cors });

		const url = new URL(req.url);
		const prefix = `/${this.token}/`;
		if (!url.pathname.startsWith(prefix)) return new Response("Not found", { status: 404, headers: cors });

		let rel: string;
		try {
			rel = decodeURIComponent(url.pathname.slice(prefix.length));
		} catch {
			return new Response("Bad path", { status: 400, headers: cors });
		}
		const file = this.resolveInside(rel);
		if (!file) return new Response("Not found", { status: 404, headers: cors });
		try {
			if (!statSync(file).isFile()) return new Response("Not found", { status: 404, headers: cors });
		} catch {
			return new Response("Not found", { status: 404, headers: cors });
		}

		// Bun.file(...).slice() gives byte ranges, which <audio> and <video> need for seeking.
		const blob = Bun.file(file);
		const size = blob.size;
		const headers: Record<string, string> = { ...cors, "Content-Type": mimeOf(file), "Accept-Ranges": "bytes", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

		const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
		if (range && (range[1] || range[2])) {
			let start = range[1] ? Number(range[1]) : size - Number(range[2]);
			let end = range[1] && range[2] ? Number(range[2]) : size - 1;
			start = Math.max(0, start);
			end = Math.min(size - 1, end);
			if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
			return new Response(blob.slice(start, end + 1), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) } });
		}
		return new Response(req.method === "HEAD" ? null : blob, { headers: { ...headers, "Content-Length": String(size) } });
	}

	/** Absolute path for opening with the system's default app, or null if not allowed. */
	absolute(rel: string): string | null {
		return this.resolveInside(rel);
	}

	// ---- file operations -------------------------------------------------------------------
	// Every operation resolves its inputs through `resolveInside`, never overwrites (conflicts get
	// "name (1)"), and returns root-relative paths so the UI can select what changed.

	private rel(absolute: string): string {
		return relative(this.root!, absolute).split(sep).join("/");
	}

	private dirInside(rel: string): string {
		const dir = this.resolveInside(rel);
		if (!dir || !statSync(dir).isDirectory()) throw new Error("That folder is outside the working folder or no longer exists.");
		return dir;
	}

	private sourceInside(rel: string): string {
		const abs = this.resolveInside(rel);
		if (!abs || abs === this.root) throw new Error(`"${rel || "The working folder"}" can't be changed.`);
		return abs;
	}

	private free(dir: string, name: string): string {
		return uniqueName(name, (candidate) => existsSync(join(dir, candidate)));
	}

	async createFolder(parentRel: string, name: string): Promise<string> {
		const problem = nameProblem(name);
		if (problem) throw new Error(problem);
		const parent = this.dirInside(parentRel);
		const target = join(parent, this.free(parent, name));
		await mkdir(target);
		return this.rel(target);
	}

	async createFile(parentRel: string, name: string, content = ""): Promise<string> {
		const problem = nameProblem(name);
		if (problem) throw new Error(problem);
		const parent = this.dirInside(parentRel);
		const target = join(parent, this.free(parent, name));
		await writeFile(target, content, { flag: "wx" });
		return this.rel(target);
	}

	async renameEntry(rel: string, name: string): Promise<string> {
		const problem = nameProblem(name);
		if (problem) throw new Error(problem);
		const source = this.sourceInside(rel);
		if (basename(source) === name) return rel;
		const target = join(dirname(source), name);
		if (existsSync(target)) throw new Error(`"${name}" already exists in this folder.`);
		await rename(source, target);
		return this.rel(target);
	}

	async move(rels: string[], destRel: string): Promise<string[]> {
		const dest = this.dirInside(destRel);
		const moved: string[] = [];
		for (const rel of rels) {
			const source = this.sourceInside(rel);
			if (dest === source || dest.startsWith(source + sep)) throw new Error(`Can't move "${basename(source)}" into itself.`);
			if (dirname(source) === dest) {
				moved.push(rel); // already there
				continue;
			}
			const target = join(dest, this.free(dest, basename(source)));
			try {
				await rename(source, target);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
				await cp(source, target, { recursive: true, errorOnExist: true, force: false });
				await rm(source, { recursive: true, force: true });
			}
			moved.push(this.rel(target));
		}
		return moved;
	}

	async copy(rels: string[], destRel: string): Promise<string[]> {
		const dest = this.dirInside(destRel);
		const copied: string[] = [];
		for (const rel of rels) {
			const source = this.sourceInside(rel);
			if (dest === source || dest.startsWith(source + sep)) throw new Error(`Can't copy "${basename(source)}" into itself.`);
			const target = join(dest, this.free(dest, basename(source)));
			await cp(source, target, { recursive: true, errorOnExist: true, force: false });
			copied.push(this.rel(target));
		}
		return copied;
	}

	async moveToTrash(rels: string[]): Promise<void> {
		const sources = rels.map((rel) => this.sourceInside(rel));
		for (const source of sources) await this.trash(source);
	}

	/** Zips the given entries (which must share a folder) into `<name>.zip` next to them. */
	async compress(rels: string[], name: string): Promise<string> {
		if (rels.length === 0) throw new Error("Nothing to compress.");
		const sources = rels.map((rel) => this.sourceInside(rel));
		const parent = dirname(sources[0]!);
		if (sources.some((source) => dirname(source) !== parent)) throw new Error("Select items from a single folder to compress them together.");
		const base = name.toLowerCase().endsWith(".zip") ? name : `${name}.zip`;
		const problem = nameProblem(base);
		if (problem) throw new Error(problem);
		const out = join(parent, this.free(parent, base));
		const names = sources.map((source) => basename(source));

		// `zip -y` stores symlinks as links instead of following them out of the folder.
		const attempts: string[][] = [["zip", "-r", "-q", "-y", out, "--", ...names], ["bsdtar", "-a", "-cf", out, "--", ...names]];
		const error = await runFirstAvailable(attempts, parent);
		if (error) {
			await rm(out, { force: true });
			throw new Error(error);
		}
		return this.rel(out);
	}

	/** Extracts an archive into a new folder named after it, next to the archive. */
	async extract(rel: string): Promise<string> {
		const archive = this.sourceInside(rel);
		if (!statSync(archive).isFile()) throw new Error("That isn't an archive file.");
		const { stem } = splitName(basename(archive));
		const parent = dirname(archive);
		const dest = join(parent, this.free(parent, stem || "extracted"));
		await mkdir(dest);

		// bsdtar reads zip, tar.*, 7z and more, and refuses absolute and `..` paths by default.
		const isZip = extensionOf(archive) === "zip";
		const attempts: string[][] = [["bsdtar", "-xf", archive, "-C", dest], ...(isZip ? [["unzip", "-q", archive, "-d", dest]] : [["tar", "-xf", archive, "-C", dest]])];
		const error = await runFirstAvailable(attempts, parent);
		if (error) {
			await rm(dest, { recursive: true, force: true });
			throw new Error(error);
		}
		return this.rel(dest);
	}

	dispose() {
		this.unwatch();
		this.server?.stop(true);
	}
}

/**
 * Runs the first command whose program exists. Returns null on success, otherwise a message for
 * the person: the failing tool's last stderr lines, or what to install when nothing was found.
 */
async function runFirstAvailable(attempts: string[][], cwd: string): Promise<string | null> {
	for (const cmd of attempts) {
		if (!Bun.which(cmd[0]!)) continue;
		const proc = Bun.spawn(cmd, { cwd, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
		const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
		if (code === 0) return null;
		return stderr.trim().split("\n").slice(-3).join("\n") || `${cmd[0]} exited with code ${code}`;
	}
	return `Needs one of: ${attempts.map((a) => a[0]).join(", ")} on your PATH.`;
}
