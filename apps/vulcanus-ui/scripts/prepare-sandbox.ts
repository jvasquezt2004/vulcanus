import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

// Official immutable release: https://github.com/astral-sh/uv/releases/tag/0.13.7
// Archive digests are also published by the release API and each .tar.gz.sha256.
// Executable digests were derived from those verified archives, without running uv.
// Linux and macOS (darwin) builds are bundled: both platforms confine agents natively.
const version = "0.13.7";
const releases = {
	linux: {
		x86_64: {
			archive: "287491da03f2a785c70fa75b13e1f849918c2f2b5415fe84876b8214eeb792f9",
			executable: "500c0ec54518b2a53380783586b75a79907d937d741ebb04236d90a50ed5ab26",
		},
		aarch64: {
			archive: "2d3ec076a0c4c0e8250bb6418c44080828b544f1a3be0b6e46adf9fb6923de45",
			executable: "f4752297fa474760b9db6586501db3ee5dd226ce49d9c0c23d6f47930d44f30e",
		},
	},
	darwin: {
		x86_64: {
			archive: "20c47e4c1f630b8abaff8c291fa9b9aa300fef92c4fbff95adf198b55287cda7",
			executable: "b345904c70c5bb715cda5a58cb74b6c53158346e806258e270a774fdaa3d7739",
		},
		aarch64: {
			archive: "81b811b57e4624df7ed3aac148e0359100d9962f3d9dce00aec533dc2e086731",
			executable: "0f333833a6d011710d3edc0e45b55d3d934aef15bb83a25b29848c241ac513b4",
		},
	},
} as const;
const triples = { linux: "unknown-linux-musl", darwin: "apple-darwin" } as const;

// https://github.com/astral-sh/uv/blob/316c827e058c16b71d5c507a20729c2995a7bcce/LICENSE-MIT
const license = `MIT License

Copyright (c) 2025 Astral Software Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

function sha256(bytes: ArrayBuffer | Uint8Array): string {
	return createHash("sha256").update(new Uint8Array(bytes)).digest("hex");
}

async function writeIfChanged(path: string, content: string): Promise<void> {
	if (await Bun.file(path).text().catch(() => "") !== content) await Bun.write(path, content);
}

export async function prepareSandboxRuntime(root: string): Promise<void> {
	const directory = resolve(root, "src-tauri/sandbox-runtime");
	const executable = resolve(directory, "uv");
	const platform = process.env.TAURI_ENV_PLATFORM ?? process.platform;
	const target = process.env.TAURI_ENV_TARGET_TRIPLE;
	const arch = process.env.TAURI_ENV_ARCH ?? target?.split("-")[0]
		?? (process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "aarch64" : process.arch);
	await mkdir(directory, { recursive: true });

	if (platform !== "linux" && platform !== "darwin") {
		// Do not package a stale executable when switching build targets.
		await rm(executable, { force: true });
		await rm(resolve(directory, "LICENSE-uv"), { force: true });
		await writeIfChanged(resolve(directory, "manifest.json"), JSON.stringify({ supported: false, platform }) + "\n");
		return;
	}
	if (arch !== "x86_64" && arch !== "aarch64") {
		throw new Error(`The ${platform} sandbox runtime is unsupported on ${arch}; supported architectures: x86_64, aarch64 (build each macOS architecture separately; there is no universal runtime)`);
	}
	const pin = releases[platform][arch];
	const name = `uv-${arch}-${triples[platform]}`;
	const url = `https://github.com/astral-sh/uv/releases/download/${version}/${name}.tar.gz`;
	const existing = await lstat(executable).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
		return undefined;
	});
	if (existing && !existing.isFile()) throw new Error(`${executable} must be a regular file`);
	const valid = existing && sha256(await Bun.file(executable).arrayBuffer()) === pin.executable;
	if (!valid) {
		const response = await fetch(url);
		if (!response.ok) throw new Error(`Downloading pinned uv ${version}: HTTP ${response.status} (${url})`);
		const archive = new Uint8Array(await response.arrayBuffer());
		if (sha256(archive) !== pin.archive) throw new Error(`SHA256 mismatch for ${url}; refusing to package uv`);
		// Extract only this known member to stdout, never arbitrary archive paths to disk.
		const extraction = Bun.spawn(["tar", "-xzOf", "-", `${name}/uv`], {
			stdin: archive,
			stdout: "pipe",
			stderr: "pipe",
		});
		const [bytes, errors, exit] = await Promise.all([
			new Response(extraction.stdout).arrayBuffer(),
			new Response(extraction.stderr).text(),
			extraction.exited,
		]);
		if (exit !== 0) throw new Error(`Extracting pinned uv failed: ${errors}`);
		if (sha256(bytes) !== pin.executable) throw new Error("Extracted uv SHA256 mismatch; refusing to package uv");
		const temporary = `${executable}.${process.pid}.${crypto.randomUUID()}`;
		try {
			await Bun.write(temporary, bytes);
			await chmod(temporary, 0o755);
			await rename(temporary, executable);
		} finally {
			await rm(temporary, { force: true });
		}
	} else {
		await chmod(executable, 0o755);
	}
	await writeIfChanged(resolve(directory, "LICENSE-uv"), license);
	await writeIfChanged(resolve(directory, "manifest.json"), JSON.stringify({
		supported: true, platform, arch, version, url,
		archiveSha256: pin.archive, executableSha256: pin.executable,
	}, null, 2) + "\n");
}
