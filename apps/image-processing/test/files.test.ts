/** Saving never replaces a file it was not told to, and a failed save leaves nothing behind. */
import { expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { FileExistsError, defaultOutput, saveFile, systemMoves, type MoveOps } from "../src/files.ts";
import { tempDir } from "./support.ts";

const noLinks = (rename: MoveOps["renameExclusive"]): MoveOps => ({
  link() {
    throw Object.assign(new Error("not supported"), { code: "ENOTSUP" });
  },
  renameExclusive: rename,
});

test("refuses to replace a file unless told to", () => {
  const dir = tempDir();
  const file = path.join(dir, "out.png");
  saveFile(new Uint8Array([1]), file, false);
  expect(() => saveFile(new Uint8Array([2]), file, false)).toThrow(FileExistsError);
  expect([...fs.readFileSync(file)]).toEqual([1]);
  saveFile(new Uint8Array([3]), file, true);
  expect([...fs.readFileSync(file)]).toEqual([3]);
  expect(fs.readdirSync(dir)).toEqual(["out.png"]);
});

test("without hard links the system's exclusive rename still never replaces", () => {
  if (!["darwin", "linux"].includes(process.platform)) return;
  const dir = tempDir();
  const file = path.join(dir, "out.png");
  const moves = noLinks(systemMoves().renameExclusive); // the real system call; only the hard link fails
  saveFile(new Uint8Array([10]), file, false, moves);
  expect(() => saveFile(new Uint8Array([20]), file, false, moves)).toThrow(FileExistsError);
  expect([...fs.readFileSync(file)]).toEqual([10]);
  expect(fs.readdirSync(dir)).toEqual(["out.png"]);
});

test("a drive with neither fails, explains, and creates nothing", () => {
  const dir = tempDir();
  const file = path.join(dir, "out.png");
  expect(() => saveFile(new Uint8Array([1]), file, false, noLinks(() => false))).toThrow("exFAT and FAT32");
  expect(fs.readdirSync(dir)).toEqual([]);
});

test("default names are numbered and stay clear of the mask", () => {
  const dir = tempDir();
  const photo = path.join(dir, "my.photo.jpg");
  expect(defaultOutput(photo, "cutout", null)).toBe(path.join(dir, "my.photo_cutout.png"));
  fs.writeFileSync(path.join(dir, "my.photo_cutout.png"), "");
  expect(defaultOutput(photo, "cutout", null)).toBe(path.join(dir, "my.photo_cutout_2.png"));
  expect(defaultOutput(photo, "cutout", path.join(dir, "MY.PHOTO_CUTOUT_2.png"))).toBe(path.join(dir, "my.photo_cutout_3.png"));
});
