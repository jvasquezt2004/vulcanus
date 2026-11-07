import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nameProblem, splitName, uniqueName } from "./names";
import { Workspace } from "./workspace";

const roots: string[] = [];
let root: string;
let ws: Workspace;
const trashed: string[] = [];

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "vulcanus-ops-"));
	roots.push(root);
	trashed.length = 0;
	ws = new Workspace(
		() => {},
		(abs) => {
			trashed.push(abs);
			rmSync(abs, { recursive: true, force: true }); // stand-in for the system trash
		},
	);
	ws.setRoot(root);
});
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const file = (rel: string, body = "x") => (mkdirSync(join(root, rel, ".."), { recursive: true }), writeFileSync(join(root, rel), body));
const ls = (rel = "") => readdirSync(join(root, rel)).sort();

describe("names", () => {
	test("splits multi-part extensions", () => {
		expect(splitName("data.tar.gz")).toEqual({ stem: "data", ext: ".tar.gz" });
		expect(splitName("notes.md")).toEqual({ stem: "notes", ext: ".md" });
		expect(splitName(".env")).toEqual({ stem: ".env", ext: "" });
	});
	test("rejects unusable names", () => {
		for (const bad of ["", " ", "a/b", "..", ".", " lead", "trail "]) expect(nameProblem(bad)).not.toBeNull();
		expect(nameProblem("notes.md")).toBeNull();
	});
	test("finds a free name keeping the extension", () => {
		const taken = new Set(["a.txt", "a (1).txt"]);
		expect(uniqueName("a.txt", (n) => taken.has(n))).toBe("a (2).txt");
	});
});

describe("create / rename", () => {
	test("creates files with extensions and folders, never overwriting", async () => {
		expect(await ws.createFile("", "notes.md", "# hi")).toBe("notes.md");
		expect(await ws.createFile("", "notes.md")).toBe("notes (1).md");
		expect(readFileSync(join(root, "notes.md"), "utf8")).toBe("# hi");
		expect(await ws.createFolder("", "docs")).toBe("docs");
		expect(await ws.createFolder("", "docs")).toBe("docs (1)");
		expect(await ws.createFile("docs", "a.json")).toBe("docs/a.json");
	});
	test("refuses bad names and parents outside the folder", async () => {
		await expect(ws.createFile("", "a/b.txt")).rejects.toThrow();
		await expect(ws.createFolder("..", "x")).rejects.toThrow();
		await expect(ws.createFolder("missing", "x")).rejects.toThrow();
	});
	test("renames, and refuses to clobber", async () => {
		file("a.txt");
		file("b.txt");
		expect(await ws.renameEntry("a.txt", "c.txt")).toBe("c.txt");
		await expect(ws.renameEntry("c.txt", "b.txt")).rejects.toThrow(/already exists/);
		await expect(ws.renameEntry("c.txt", "x/y")).rejects.toThrow();
		await expect(ws.renameEntry("", "x")).rejects.toThrow(); // the root itself
	});
});

describe("move / copy / trash", () => {
	test("moves into a folder and suffixes on conflict", async () => {
		file("a.txt", "one");
		file("dir/a.txt", "two");
		expect(await ws.move(["a.txt"], "dir")).toEqual(["dir/a (1).txt"]);
		expect(readFileSync(join(root, "dir/a.txt"), "utf8")).toBe("two"); // untouched
		expect(ls()).toEqual(["dir"]);
	});
	test("moving a folder into itself or a descendant is refused", async () => {
		file("a/b/c.txt");
		await expect(ws.move(["a"], "a")).rejects.toThrow(/itself/);
		await expect(ws.move(["a"], "a/b")).rejects.toThrow(/itself/);
		expect(existsSync(join(root, "a/b/c.txt"))).toBe(true);
	});
	test("moving to where it already is is a no-op", async () => {
		file("a.txt");
		expect(await ws.move(["a.txt"], "")).toEqual(["a.txt"]);
	});
	test("copies files and folders", async () => {
		file("src/x.txt", "data");
		file("dest/keep.txt");
		expect(await ws.copy(["src"], "dest")).toEqual(["dest/src"]);
		expect(readFileSync(join(root, "dest/src/x.txt"), "utf8")).toBe("data");
		expect(await ws.copy(["src"], "dest")).toEqual(["dest/src (1)"]);
		expect(existsSync(join(root, "src/x.txt"))).toBe(true);
	});
	test("cannot reach outside the working folder", async () => {
		const outside = mkdtempSync(join(tmpdir(), "vulcanus-out-"));
		roots.push(outside);
		writeFileSync(join(outside, "secret.txt"), "s");
		symlinkSync(outside, join(root, "link"));
		file("a.txt");
		await expect(ws.move(["../" + outside.split("/").pop() + "/secret.txt"], "")).rejects.toThrow();
		await expect(ws.move(["link/secret.txt"], "")).rejects.toThrow();
		await expect(ws.move(["a.txt"], "link")).rejects.toThrow();
		await expect(ws.copy(["link"], "")).rejects.toThrow();
		expect(existsSync(join(outside, "secret.txt"))).toBe(true);
	});
	test("trash goes through the injected trash and never touches the root", async () => {
		file("a.txt");
		await ws.moveToTrash(["a.txt"]);
		expect(trashed).toEqual([join(root, "a.txt")]);
		await expect(ws.moveToTrash([""])).rejects.toThrow();
	});
});

describe("compress / extract", () => {
	test("round-trips several entries through a zip", async () => {
		file("pack/a.txt", "A");
		file("pack/sub/b.txt", "B");
		file("pack/c.txt", "C");
		const zip = await ws.compress(["pack/a.txt", "pack/sub"], "bundle");
		expect(zip).toBe("pack/bundle.zip");
		const out = await ws.extract(zip);
		expect(out).toBe("pack/bundle");
		expect(ls("pack/bundle")).toEqual(["a.txt", "sub"]);
		expect(readFileSync(join(root, "pack/bundle/sub/b.txt"), "utf8")).toBe("B");
		// a second archive with the same name does not overwrite the first
		expect(await ws.compress(["pack/c.txt"], "bundle")).toBe("pack/bundle (1).zip");
	});
	test("refuses to compress entries from different folders", async () => {
		file("a/x.txt");
		file("b/y.txt");
		await expect(ws.compress(["a/x.txt", "b/y.txt"], "z")).rejects.toThrow(/single folder/);
	});
	test("extracts tar.gz into a folder named after it", async () => {
		file("data/f.txt", "T");
		Bun.spawnSync(["tar", "-czf", join(root, "pkg.tar.gz"), "-C", root, "data"]);
		expect(await ws.extract("pkg.tar.gz")).toBe("pkg");
		expect(readFileSync(join(root, "pkg/data/f.txt"), "utf8")).toBe("T");
		// extracting again never overwrites the first result
		expect(await ws.extract("pkg.tar.gz")).toBe("pkg (1)");
	});
	test("a zip-slip archive cannot write outside its folder", async () => {
		const evil = join(root, "evil.zip");
		const py = Bun.spawnSync(["python3", "-c", `import zipfile; z=zipfile.ZipFile(${JSON.stringify(evil)},'w'); z.writestr('../escaped.txt','x'); z.writestr('ok.txt','y'); z.close()`]);
		if (py.exitCode !== 0) return; // no python3 here; the property is still enforced by bsdtar/unzip
		await ws.extract("evil.zip").catch(() => {}); // may fail or skip the bad entry; either is fine
		expect(existsSync(join(root, "escaped.txt"))).toBe(false);
		expect(existsSync(join(root, "..", "escaped.txt"))).toBe(false);
	});
	test("a non-archive reports an error and leaves no folder behind", async () => {
		file("fake.zip", "not a zip");
		await expect(ws.extract("fake.zip")).rejects.toThrow();
		expect(ls()).toEqual(["fake.zip"]);
	});
});
