import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from "./workspace";

let root: string;
let outside: string;
let ws: Workspace;
let base: string;

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "vulcanus-ws-"));
	outside = mkdtempSync(join(tmpdir(), "vulcanus-out-"));
	writeFileSync(join(outside, "secret.txt"), "top secret");
	writeFileSync(join(root, "hello.txt"), "0123456789");
	writeFileSync(join(root, "clip.mp3"), "ID3");
	writeFileSync(join(root, ".hidden"), "x");
	mkdirSync(join(root, "sub"));
	writeFileSync(join(root, "sub", "a.png"), "png");
	symlinkSync(outside, join(root, "escape")); // link out of the root
	ws = new Workspace(() => {});
	ws.setRoot(root);
	base = ws.fileServer().base;
});
afterAll(() => ws.dispose());

describe("list", () => {
	test("classifies entries, hides dotfiles, counts children", async () => {
		const listing = await ws.list("");
		const byName = Object.fromEntries(listing.entries.map((e) => [e.name, e]));
		expect(byName["hello.txt"]?.kind).toBe("text");
		expect(byName["clip.mp3"]?.kind).toBe("audio");
		expect(byName["sub"]?.kind).toBe("folder");
		expect(byName["sub"]?.children).toBe(1);
		expect(byName[".hidden"]).toBeUndefined();
	});
	test("refuses to list outside the root", async () => {
		await expect(ws.list("..")).rejects.toThrow();
		await expect(ws.list("escape")).rejects.toThrow();
		await expect(ws.list("/etc")).rejects.toThrow();
	});
});

describe("file server", () => {
	const get = (path: string, init?: RequestInit) => fetch(`${base}/${path}`, init);

	test("serves files with ranges", async () => {
		const full = await get("hello.txt");
		expect(await full.text()).toBe("0123456789");
		const part = await get("hello.txt", { headers: { Range: "bytes=2-4" } });
		expect(part.status).toBe(206);
		expect(await part.text()).toBe("234");
		expect(part.headers.get("content-range")).toBe("bytes 2-4/10");
		const suffix = await get("hello.txt", { headers: { Range: "bytes=-3" } });
		expect(await suffix.text()).toBe("789");
	});
	test("serves nested paths", async () => {
		expect((await get("sub/a.png")).status).toBe(200);
		expect((await get("sub%2Fa.png")).status).toBe(200);
	});
	test("rejects traversal and symlink escapes", async () => {
		expect((await get("..%2F..%2Fetc%2Fpasswd")).status).toBe(404);
		expect((await get("escape/secret.txt")).status).toBe(404);
		expect((await get("escape%2Fsecret.txt")).status).toBe(404);
	});
	test("requires the token", async () => {
		const origin = new URL(base).origin;
		expect((await fetch(`${origin}/wrongtoken/hello.txt`)).status).toBe(404);
		expect((await fetch(`${origin}/hello.txt`)).status).toBe(404);
	});
	test("serves HTML as plain text so it can never run", async () => {
		writeFileSync(join(root, "page.html"), "<script>1</script>");
		expect((await get("page.html")).headers.get("content-type")).toContain("text/plain");
	});
});
