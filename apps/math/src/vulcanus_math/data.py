"""Reading the tools' inputs with the standard library: numpy is imported by the caller, when a tool runs."""

import csv
import json
from pathlib import Path


class InputError(ValueError):
    """Bad input data: reported as the tool's failure (exit code 1)."""


def _path(file: str) -> Path:
    path = Path(file).expanduser().resolve()
    if not path.is_file():
        raise InputError(f"No file at {path}")
    return path


def _number(text: str) -> float | None:
    text = text.strip()
    if text in ("", "NA", "N/A", "NaN", "nan", "null", "None"):
        return None
    try:
        return float(text)
    except ValueError:
        return None


def read_table(file: str) -> dict[str, list]:
    """Columns of a CSV (header row) or JSON array of objects. Numeric cells become floats, empty ones None."""
    path = _path(file)
    if path.suffix.lower() in (".json", ".jsonl", ".ndjson"):
        text = path.read_text(encoding="utf-8")
        rows = [json.loads(line) for line in text.splitlines() if line.strip()] if path.suffix.lower() != ".json" else json.loads(text)
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            raise InputError(f"{file}: expected a JSON array of objects")
        names = list(dict.fromkeys(key for row in rows for key in row))
        return {name: [row.get(name) for row in rows] for name in names}
    with path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.reader(handle)
        header = next(reader, None)
        if not header:
            raise InputError(f"{file} is empty")
        names = [name.strip() for name in header]
        columns: dict[str, list] = {name: [] for name in names}
        for row in reader:
            if not any(cell.strip() for cell in row):
                continue
            for i, name in enumerate(names):
                cell = row[i] if i < len(row) else ""
                number = _number(cell)
                columns[name].append(number if number is not None or cell.strip() in ("", "NA", "N/A", "NaN", "nan", "null", "None") else cell.strip())
        return columns


def numeric_column(table: dict[str, list], name: str, file: str) -> list[float]:
    """A column's values as floats, missing values dropped; an error naming the columns there are."""
    if name not in table:
        raise InputError(f"{file} has no column {name!r} (columns: {', '.join(table)})")
    values = [value for value in table[name] if value is not None]
    if any(not isinstance(value, (int, float)) for value in values):
        raise InputError(f"Column {name!r} of {file} is not numeric")
    return [float(value) for value in values]


def read_matrix(file: str) -> tuple[list[list[float]], list[str] | None]:
    """A numeric matrix from CSV: a non-numeric first row is a header; a non-numeric first column labels rows."""
    path = _path(file)
    with path.open(newline="", encoding="utf-8-sig") as handle:
        rows = [row for row in csv.reader(handle) if any(cell.strip() for cell in row)]
    if not rows:
        raise InputError(f"{file} is empty")
    header = None
    if any(_number(cell) is None for cell in rows[0]):
        header, rows = [cell.strip() for cell in rows[0]], rows[1:]
    labelled = rows and all(_number(row[0]) is None for row in rows)
    if labelled:
        rows = [row[1:] for row in rows]
        header = header[1:] if header else None
    matrix = []
    for r, row in enumerate(rows):
        values = [_number(cell) for cell in row]
        if any(value is None for value in values):
            raise InputError(f"{file}: row {r + 1} has a missing or non-numeric cell")
        matrix.append(values)
    if not matrix or len({len(row) for row in matrix}) != 1:
        raise InputError(f"{file}: every row must have the same number of numeric cells")
    return matrix, header


def write_csv(file: str, header: list[str], rows: list[list]) -> str:
    path = Path(file).expanduser().resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(header)
        writer.writerows(rows)
    return str(path)
