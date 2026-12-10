/** `vulcanus-models redact-texts`: redact several texts in one process, with placeholders shared across them.
 *
 *   echo '{"texts": ["Ana lives in Berlin", "Ana Pérez"]}' | vulcanus-models redact-texts
 *   → {"texts": ["[GIVEN_NAME_1] lives in [CITY_1]", "[GIVEN_NAME_1] [SURNAME_1]"]}
 *
 * The memory servers use it for memory_recall(redact=true). Each text goes to Redact on its own (the model
 * is most accurate on clean, short text); the SDK numbers placeholders per call and per occurrence, so they
 * are renumbered here: one placeholder per label and value across every text. The texts come on stdin and
 * nothing is written to disk, so the real values never leave this process.
 */
import { z } from "zod";

export type Redaction = { redactedText: string; items: { label: string; original: string; placeholder: string }[] };
export type RedactOne = (text: string, minConfidence: number) => Promise<Redaction>;

const Input = z.object({
  texts: z.array(z.string()),
  min_confidence: z.number().min(0).max(1).default(0.6),
});

/** "Pérez's" and "Pérez" are one person: case, possessives and surrounding punctuation do not count. */
function sameValue(original: string): string {
  return original
    .trim()
    .toLowerCase()
    .replace(/['’]s$/u, "")
    .replace(/^[^\p{L}\p{N}+]+|[^\p{L}\p{N}]+$/gu, "");
}

export async function redactTexts(input: unknown, redactOne: RedactOne): Promise<{ texts: string[] }> {
  const { texts, min_confidence } = Input.parse(input);
  const shared = new Map<string, string>(); // label + value → placeholder across all texts
  const counts = new Map<string, number>();
  const out: string[] = [];
  for (const text of texts) {
    if (!text.trim()) {
      out.push(text);
      continue;
    }
    const result = await redactOne(text, min_confidence);
    const local = new Map<string, string>(); // this call's placeholder → shared one
    for (const item of result.items) {
      const key = `${item.label}\u0000${sameValue(item.original)}`;
      let placeholder = shared.get(key);
      if (!placeholder) {
        const n = (counts.get(item.label) ?? 0) + 1;
        counts.set(item.label, n);
        placeholder = `[${item.label}_${n}]`;
        shared.set(key, placeholder);
      }
      local.set(item.placeholder, placeholder);
    }
    // One pass, so a shared placeholder is never itself rewritten.
    out.push(result.redactedText.replace(/\[[A-Z][A-Z_]*_\d+\]/g, (p) => local.get(p) ?? p));
  }
  return { texts: out };
}
