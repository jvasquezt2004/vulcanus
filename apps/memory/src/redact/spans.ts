/** Port of packages/vulcanus-redact/src/vulcanus_redact/spans.py. */

export interface Span {
  start: number;
  end: number;
  label: string;
  score: number;
}

export function isWordChar(text: string, i: number): boolean {
  if (i < 0 || i >= text.length) return false;
  const c = text[i]!;
  return /[\p{L}\p{N}]/u.test(c) || /\p{M}/u.test(c);
}

export function isSpace(text: string, i: number): boolean {
  return i >= 0 && i < text.length && /\s/.test(text[i]!);
}

/** Join spans of one label that touch or overlap; drop spans swallowed by another label's span. */
export function mergeSameLabel(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start) || a.label.localeCompare(b.label))) {
    if (out.length && s.label === out[out.length - 1]!.label && s.start <= out[out.length - 1]!.end) {
      out[out.length - 1]!.end = Math.max(out[out.length - 1]!.end, s.end);
    } else if (!out.length || s.start >= out[out.length - 1]!.end) {
      out.push({ ...s });
    }
  }
  return out;
}

export function byPosition(spans: Span[]): Span[] {
  return [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
}
