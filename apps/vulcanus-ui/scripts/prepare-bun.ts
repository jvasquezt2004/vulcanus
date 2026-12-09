import { createHash } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Official immutable release: https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5
// Archive digests are the release's SHASUMS256.txt; executable digests were derived from those
// verified archives. Same pins as apps/vulcanus-macos/scripts/prepare-bun.sh (darwin there).
// The bundled bun runs the Bun capabilities (gateway, memory) when bun is not on the user's PATH.
export const BUN_VERSION = "1.4.5";
const releases = {
	linux: {
		x86_64: {
			name: "bun-linux-x64",
			archive: "94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb",
			executable: "f05d28a3862f4b84395c7fa32480b835dd47482e80b7e7a49a115227f0c06083",
		},
		aarch64: {
			name: "bun-linux-aarch64",
			archive: "18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84",
			executable: "04778f1f42399a69d086853e9c7af4acf574b2f21a43d0dc673853d8b84a2923",
		},
	},
} as const;

function sha256(bytes: ArrayBuffer | Uint8Array): string {
	return createHash("sha256").update(new Uint8Array(bytes)).digest("hex");
}

async function writeIfChanged(path: string, content: string): Promise<void> {
	if (await Bun.file(path).text().catch(() => "") !== content) await Bun.write(path, content);
}

/** The pinned bun at `src-tauri/sandbox-runtime/bun` (Linux targets only), verified twice. */
export async function prepareBunRuntime(root: string): Promise<void> {
	const directory = resolve(root, "src-tauri/sandbox-runtime");
	const executable = resolve(directory, "bun");
	const platform = process.env.TAURI_ENV_PLATFORM ?? process.platform;
	const target = process.env.TAURI_ENV_TARGET_TRIPLE;
	const arch = process.env.TAURI_ENV_ARCH ?? target?.split("-")[0]
		?? (process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "aarch64" : process.arch);
	await mkdir(directory, { recursive: true });
	if (platform !== "linux" || (arch !== "x86_64" && arch !== "aarch64")) {
		await rm(executable, { force: true });
		await rm(resolve(directory, "LICENSE-bun.md"), { force: true });
		await rm(resolve(directory, "bun-manifest.json"), { force: true });
		return;
	}
	const pin = releases.linux[arch];
	const url = `https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/${pin.name}.zip`;
	const existing = await lstat(executable).catch(() => undefined);
	if (existing && !existing.isFile()) throw new Error(`${executable} must be a regular file`);
	if (!existing || sha256(await Bun.file(executable).arrayBuffer()) !== pin.executable) {
		const response = await fetch(url);
		if (!response.ok) throw new Error(`Downloading pinned bun ${BUN_VERSION}: HTTP ${response.status} (${url})`);
		const archive = new Uint8Array(await response.arrayBuffer());
		if (sha256(archive) !== pin.archive) throw new Error(`SHA256 mismatch for ${url}; refusing to package bun`);
		const work = await mkdtemp(join(tmpdir(), "vulcanus-bun-"));
		try {
			await Bun.write(join(work, "bun.zip"), archive);
			// Extract only this known member to stdout, never arbitrary archive paths to disk.
			const unzip = Bun.spawn(["unzip", "-p", join(work, "bun.zip"), `${pin.name}/bun`], { stdout: "pipe", stderr: "pipe" });
			const [bytes, errors, exit] = await Promise.all([
				new Response(unzip.stdout).arrayBuffer(),
				new Response(unzip.stderr).text(),
				unzip.exited,
			]);
			if (exit !== 0) throw new Error(`Extracting pinned bun failed (is unzip installed?): ${errors}`);
			if (sha256(bytes) !== pin.executable) throw new Error("Extracted bun SHA256 mismatch; refusing to package bun");
			const temporary = join(work, "bun");
			await Bun.write(temporary, bytes);
			await chmod(temporary, 0o755);
			await rename(temporary, executable).catch(async () => {
				await copyFile(temporary, executable);
				await chmod(executable, 0o755);
			});
		} finally {
			await rm(work, { recursive: true, force: true });
		}
	} else {
		await chmod(executable, 0o755);
	}
	await copyFile(resolve(root, "scripts/bun-LICENSE.md"), resolve(directory, "LICENSE-bun.md"));
	await writeIfChanged(resolve(directory, "bun-manifest.json"), JSON.stringify({
		platform, arch, version: BUN_VERSION, url, archiveSha256: pin.archive, executableSha256: pin.executable,
	}, null, 2) + "\n");
}

/**
 * Single-file builds of the Bun capabilities that need no node_modules (`gateway`, `memory`) at
 * `src-tauri/bundled-apps/<app>/`, shipped as the app's `apps/` resource. With the bundled bun they
 * work on a machine without bun, uv or Python. `vulcanus-ort` (embeddings) stays external: without
 * it the gateway searches by keywords and memory recalls through FTS5.
 */
export async function prepareBundledApps(root: string): Promise<void> {
	const apps = resolve(root, "..");
	const out = resolve(root, "src-tauri/bundled-apps");
	await rm(out, { recursive: true, force: true });
	for (const [app, entry] of [["gateway", "src/main.ts"], ["memory", "src/index.ts"]] as const) {
		const target = resolve(out, app);
		await mkdir(resolve(target, "dist"), { recursive: true });
		const build = Bun.spawnSync(
			["bun", "build", entry, "--outfile", resolve(target, "dist/index.js"), "--target", "bun", "--external", "vulcanus-ort", "--minify"],
			{ cwd: resolve(apps, app), stdout: "ignore", stderr: "pipe" },
		);
		if (build.exitCode !== 0) throw new Error(`Building the bundled ${app}: ${build.stderr.toString()}`);
		const pkg = await Bun.file(resolve(apps, app, "package.json")).json();
		await Bun.write(resolve(target, "package.json"), JSON.stringify({ name: pkg.name, version: pkg.version, type: "module", private: true }, null, 2) + "\n");
		const manifest = resolve(apps, app, "vulcanus-mcp.json");
		if (await Bun.file(manifest).exists()) await copyFile(manifest, resolve(target, "vulcanus-mcp.json"));
	}
}
