/** Reading the tools' inputs: CSV with a header row, or JSON (an array of objects, or of arrays).
 *
 * Paths are relative to the working folder. Numbers stay numbers; empty cells are null.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export type Row = Record<string, unknown>;

export class InputError extends Error {}

/** CSV rows (quoted fields, "" escapes, CRLF, BOM) as arrays of raw strings. */
export function splitCsv(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const value = (raw: string): unknown => {
  const text = raw.trim();
  if (text === "") return null;
  const number = Number(text);
  return Number.isFinite(number) && /^[-+]?(\d|\.\d)/.test(text) ? number : text;
};

function readText(file: string): string {
  const full = path.resolve(file);
  if (!fs.existsSync(full)) throw new InputError(`No file at ${full}`);
  return fs.readFileSync(full, "utf8");
}

/** Rows keyed by column (CSV header, or JSON object keys). */
export function readRows(file: string): Row[] {
  const text = readText(file);
  if (/\.(json|jsonl|ndjson)$/i.test(file) || /^\s*[[{]/.test(text)) {
    const data = /\.(jsonl|ndjson)$/i.test(file)
      ? text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l))
      : JSON.parse(text);
    const list = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : null;
    if (!list) throw new InputError(`${file}: expected a JSON array of objects`);
    return list.map((item: unknown, i: number) => {
      if (item && typeof item === "object" && !Array.isArray(item)) return item as Row;
      throw new InputError(`${file}: item ${i} is not an object`);
    });
  }
  const [header, ...body] = splitCsv(text);
  if (!header) throw new InputError(`${file} is empty`);
  const names = header.map((h) => h.trim());
  return body.map((cells) => Object.fromEntries(names.map((name, i) => [name, value(cells[i] ?? "")])));
}

/** A numeric matrix with row and column labels: CSV whose first column labels the rows. */
export function readMatrix(file: string): { rows: string[]; columns: string[]; values: number[][] } {
  const [header, ...body] = splitCsv(readText(file));
  if (!header || header.length < 2 || !body.length) throw new InputError(`${file}: expected a header row and labelled rows`);
  const columns = header.slice(1).map((h) => h.trim());
  const rows: string[] = [];
  const values = body.map((cells, r) => {
    rows.push((cells[0] ?? "").trim() || String(r));
    return columns.map((column, c) => {
      const number = Number((cells[c + 1] ?? "").trim());
      if (!Number.isFinite(number)) throw new InputError(`${file}: row ${rows[r]}, column ${column} is not a number`);
      return number;
    });
  });
  return { rows, columns, values };
}

/** A required column, with a message naming the ones there are. */
export function column(rows: Row[], name: string, file: string): void {
  if (rows.length && !(name in rows[0]!)) {
    throw new InputError(`${file} has no column "${name}" (columns: ${Object.keys(rows[0]!).join(", ")})`);
  }
}

export function numberOf(row: Row, name: string, fallback: number, file: string): number {
  const raw = row[name];
  if (raw === undefined || raw === null || raw === "") return fallback;
  const number = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(number)) throw new InputError(`${file}: "${name}" must be a number, got ${JSON.stringify(raw)}`);
  return number;
}

/** Writes a JSON result file and returns its absolute path. */
export function writeJson(file: string, data: unknown): string {
  const full = path.resolve(file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(data, null, 2) + "\n");
  return full;
}
