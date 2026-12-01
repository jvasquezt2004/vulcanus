/** CSV parsing: quoted fields, embedded commas/quotes/newlines, CRLF, trailing newline, BOM.
 *
 * A hand-rolled parser matching the Python port's pandas-flavored behavior (empty cells are
 * missing values, the first row is the header). ~120 lines, no new dependency.
 */
import * as fs from "node:fs";

export interface CsvDataset {
  /** Column names, in file order. */
  columns: string[];
  /**
   * Rows keyed by column name. Missing values are `null`; numbers are `number`; text stays string.
   * 2D non-rectangular rows are filled with nulls so every row has every column.
   */
  rows: Array<Record<string, unknown>>;
  /** Columns whose non-null cells are all numbers — the "numeric" type the tools check for. */
  numeric: Set<string>;
  /** Whether the dataset is empty (no rows). */
  empty: boolean;
}

const MISSING = new Set(["", "NA", "N/A", "NaN", "null", "None", "NULL", "NaT", "\u00a0"]);

/** Split `text` into rows of raw string cells. */
export function splitCsvRows(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // BOM
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let inQuotes = false;
  let index = 0;
  while (index < text.length) {
    const ch = text[index]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
        index += 1;
        continue;
      }
      cell += ch;
      index += 1;
      continue;
    }
    if (quoted && ch === ",") {
      row.push(cell);
      cell = "";
      quoted = false;
      index += 1;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      inQuotes = true;
      index += 1;
      continue;
    }
    if (ch === ",") {
      row.push(cell);
      cell = "";
      index += 1;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      row.push(cell);
      cell = "";
      if (ch === "\r" && text[index + 1] === "\n") index += 1;
      rows.push(row);
      row = [];
      index += 1;
      continue;
    }
    cell += ch;
    index += 1;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function parseCsvText(text: string): CsvDataset {
  const rows = splitCsvRows(text);
  if (rows.length === 0) {
    return { columns: [], rows: [], numeric: new Set(), empty: true };
  }
  const columns = rows[0]!.map((name) => name.trim());
  const typed: Array<Record<string, unknown>> = [];
  for (const raw of rows.slice(1)) {
    // Pad or truncate to the header width, like pandas does (missing tail cells are blank).
    const row: Record<string, unknown> = {};
    for (let i = 0; i < columns.length; i++) {
      row[columns[i]!] = raw[i] ?? "";
    }
    typed.push(row);
  }
  // Number detection: a column is numeric when every non-empty, non-missing cell parses as a number.
  const numeric = new Set<string>();
  for (const column of columns) {
    let sawValue = false;
    let allNumeric = true;
    for (const row of typed) {
      const value = row[column];
      if (typeof value !== "string") {
        allNumeric = false;
        break;
      }
      const trimmed = value.trim();
      if (trimmed === "") continue;
      if (MISSING.has(trimmed)) continue;
      sawValue = true;
      if (!Number.isFinite(Number(trimmed))) {
        allNumeric = false;
        break;
      }
    }
    if (sawValue && allNumeric) numeric.add(column);
  }
  const rowsTyped = typed.map((row) => {
    const out: Record<string, unknown> = {};
    for (const column of columns) {
      const value = row[column];
      if (numeric.has(column)) {
        const trimmed = (value as string).trim();
        out[column] = trimmed === "" || MISSING.has(trimmed) ? null : Number(trimmed);
      } else {
        const trimmed = (value as string).trim();
        out[column] = trimmed === "" || MISSING.has(trimmed) ? null : value;
      }
    }
    return out;
  });
  return { columns, rows: rowsTyped, numeric, empty: rowsTyped.length === 0 };
}

export function readCsv(path: string): CsvDataset {
  const text = fs.readFileSync(path, "utf8");
  const dataset = parseCsvText(text);
  return dataset;
}

export function isNumeric(dataset: CsvDataset, column: string): boolean {
  return dataset.numeric.has(column);
}

/** The numeric column re-read as numbers, e.g. [1, 2, 3]; missing values are null. */
export function numericColumn(dataset: CsvDataset, column: string): Array<number | null> {
  return dataset.rows.map((row) => (row[column] as number | null) ?? null);
}

export function columnValues(dataset: CsvDataset, column: string): unknown[] {
  return dataset.rows.map((row) => row[column] ?? null);
}
