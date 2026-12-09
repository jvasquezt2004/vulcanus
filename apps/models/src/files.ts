/** Output paths and writes shared by the tools: `<prefix>_<suffix>` next to the input by default. */
import * as fs from "node:fs";
import * as path from "node:path";

/** The input path without its extension: `/a/b/talk.m4a` → `/a/b/talk`. */
export function stem(file: string): string {
  const ext = path.extname(file);
  return ext ? file.slice(0, -ext.length) : file;
}

/** `<out or input stem><suffix>`, absolute. */
export function outputPath(input: string, out: string | null | undefined, suffix: string): string {
  return path.resolve(`${out ?? stem(input)}${suffix}`);
}

export function writeText(file: string, text: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
  return file;
}

export function writeJson(file: string, value: unknown, indent = 4): string {
  return writeText(file, JSON.stringify(value, null, indent));
}

/** A file only the user can read: the personal-data mapping holds real values. */
export function writePrivate(file: string, text: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, "w", 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeSync(fd, text);
  } finally {
    fs.closeSync(fd);
  }
  return file;
}

export function writeBytes(file: string, bytes: Uint8Array): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return file;
}
