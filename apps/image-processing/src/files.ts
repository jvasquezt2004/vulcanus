/** Paths and saving: a result appears complete or not at all, and never replaces a file it was not told to. */
import * as fs from "node:fs";
import * as path from "node:path";

export class FileExistsError extends Error {}

/** Whether `p` names something, including a dangling link. */
export function taken(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** The resolved path with case and Unicode form evened out, as macOS compares names (for files not there yet). */
export function spelling(p: string): string {
  return path.resolve(p).normalize("NFD").toLowerCase().normalize("NFC");
}

/** Whether two paths name one file, through links, `..` and case-insensitive filesystems. */
export function sameFile(a: string, b: string): boolean {
  try {
    const sa = fs.statSync(a);
    const sb = fs.statSync(b);
    return sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    return resolvedThroughParent(a) === resolvedThroughParent(b);
  }
}

function resolvedThroughParent(p: string): string {
  const absolute = path.resolve(p);
  try {
    return fs.realpathSync(absolute);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute));
    } catch {
      return absolute;
    }
  }
}

/** photo.jpg -> photo_cutout.png, then photo_cutout_2.png, ...: a default name never replaces a file. */
export function defaultOutput(image: string, suffix: string, avoid: string | null): string {
  const dir = path.dirname(image);
  const stem = path.basename(image, path.extname(image));
  for (let n = 1; ; n++) {
    const candidate = path.join(dir, `${stem}_${suffix}${n === 1 ? "" : `_${n}`}.png`);
    if (!taken(candidate) && (avoid === null || spelling(candidate) !== spelling(avoid))) return candidate;
  }
}

export interface MoveOps {
  link(source: string, destination: string): void;
  /** An atomic rename that fails if the destination exists; false when the drive cannot do it. */
  renameExclusive(source: string, destination: string): boolean;
}

const UNSAFE_DRIVE =
  "this drive cannot create a file without the risk of replacing one (usual for exFAT and FAT32 on macOS). " +
  "Save to another drive with output_file, or name output_file and set overwrite";

/** Write `bytes` to `destination`. Without `overwrite` an existing file is never replaced (FileExistsError). */
export function saveFile(bytes: Uint8Array, destination: string, overwrite: boolean, ops: MoveOps = systemMoves()): void {
  const dir = path.dirname(destination);
  fs.mkdirSync(dir, { recursive: true });
  const partial = path.join(dir, `.image-${crypto.randomUUID()}.png.part`);
  try {
    fs.writeFileSync(partial, bytes, { flag: "wx" });
    if (overwrite) fs.renameSync(partial, destination);
    else moveToNewFile(partial, destination, ops);
  } finally {
    fs.rmSync(partial, { force: true });
  }
}

export function moveToNewFile(source: string, destination: string, ops: MoveOps): void {
  try {
    ops.link(source, destination); // atomic, and fails if the destination exists
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new FileExistsError(`${destination} already exists`);
  }
  // A filesystem without hard links (exFAT, some network shares).
  if (ops.renameExclusive(source, destination)) return;
  if (taken(destination)) throw new FileExistsError(`${destination} already exists`);
  throw new Error(`${destination}: ${UNSAFE_DRIVE}`);
}

/** renamex_np(RENAME_EXCL) on macOS, renameat2(RENAME_NOREPLACE) on Linux glibc; false where neither works. */
export function systemMoves(): MoveOps {
  return {
    link: (source, destination) => fs.linkSync(source, destination),
    renameExclusive(source, destination) {
      try {
        const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
        const c = (text: string) => ptr(Buffer.from(`${text}\0`));
        if (process.platform === "darwin") {
          const lib = dlopen("/usr/lib/libSystem.B.dylib", {
            renamex_np: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
          });
          try {
            return lib.symbols.renamex_np(c(source), c(destination), 0x4) === 0;
          } finally {
            lib.close();
          }
        }
        if (process.platform === "linux") {
          const lib = dlopen("libc.so.6", {
            renameat2: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
          });
          try {
            return lib.symbols.renameat2(-100, c(source), -100, c(destination), 0x1) === 0;
          } finally {
            lib.close();
          }
        }
      } catch {
        // no such function here
      }
      return false;
    },
  };
}
