/** Deterministic placeholder redaction for memory recall — no model files, no download.
 *
 * Structured identifiers (emails, phones, cards, IDs...) are found by checksum-gated patterns
 * (deterministic.ts); names and addresses are not detected here (the neural path does that),
 * so what comes out is still "structured data only". If an installed vulcanus-redact helper is
 * discoverable, pass `neuralCommand` — the deterministic port is always the fallback.
 */
import { detect, OWNED } from "./redact/deterministic";

export const LABELS = [
  "GIVEN_NAME", "SURNAME", "STREET_NAME", "BUILDING_NUMBER", "SECONDARY_ADDRESS", "CITY", "STATE", "ZIP_CODE", "EMAIL", "PHONE",
  "CREDIT_CARD", "BANK_ACCOUNT", "ROUTING_NUMBER", "IP_ADDRESS", "URL", "GOVERNMENT_ID", "PASSPORT", "DRIVERS_LICENSE", "TAX_ID",
  "SSN", "IMEI", "ORG",
] as const;

export type Label = (typeof LABELS)[number];

export const DEFAULT_LABELS = new Set(LABELS);
DEFAULT_LABELS.delete("ORG");

export interface Item {
  label: string;
  original: string;
  placeholder: string;
  confidence: number;
  start: number;
  end: number;
}

export interface Redaction {
  redacted_text: string;
  items: Item[];
}

const OWNED_WITH_PHONE = new Set([...OWNED, "PHONE"]);

export function redact(text: string, labels: Set<string> | null = null, minConfidence = 0.6): Redaction {
  const allowed = labels ?? DEFAULT_LABELS;
  const threshold = Math.min(1.0, Math.max(0.0, Number.isFinite(minConfidence) ? minConfidence : 0.6));
  const spans = detect(text, OWNED_WITH_PHONE)
    .filter((s) => allowed.has(s.label) && s.score >= threshold)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const counts: Record<string, number> = {};
  const items: Item[] = [];
  const out: string[] = [];
  let last = 0;
  for (const s of spans) {
    if (!(last <= s.start && s.start < s.end && s.end <= text.length)) continue;
    counts[s.label] = (counts[s.label] ?? 0) + 1;
    const placeholder = `[${s.label}_${counts[s.label]}]`;
    items.push({ label: s.label, original: text.slice(s.start, s.end), placeholder, confidence: s.score, start: s.start, end: s.end });
    out.push(text.slice(last, s.start), placeholder);
    last = s.end;
  }
  out.push(text.slice(last));
  return { redacted_text: out.join(""), items };
}

/** Exported so the memory recall tool can pass the one-string helper through. */
export async function withDeterministicRedaction(text: string, neuralCommand?: string): Promise<string> {
  if (neuralCommand) {
    try {
      const result = await spawnRedactCommand(neuralCommand, text);
      if (result) return result;
    } catch {
      // fall back to deterministic redaction
    }
  }
  return redact(text).redacted_text;
}

async function spawnRedactCommand(command: string, text: string): Promise<string | null> {
  const parts = command.split(" ");
  const [cmd, ...args] = parts;
  const proc = Bun.spawn([cmd!, ...args], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  proc.stdin!.write(text);
  proc.stdin!.end();
  const stdout = await new Response(proc.stdout).text();
  const code = await proc.exited;
  if (code !== 0) return null;
  return stdout.trimEnd();
}
