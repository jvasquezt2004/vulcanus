import { expect, test } from "bun:test";
import { redactTexts, type Redaction } from "../src/redact-texts.ts";

/** Stands in for the SDK: per-call, per-occurrence numbering, like Redact's own output. */
function fakeRedact(found: Record<string, string>) {
  const calls: string[] = [];
  const redactOne = async (text: string): Promise<Redaction> => {
    calls.push(text);
    const counts: Record<string, number> = {};
    const items: Redaction["items"] = [];
    let redactedText = text;
    for (const [original, label] of Object.entries(found)) {
      while (redactedText.includes(original)) {
        counts[label] = (counts[label] ?? 0) + 1;
        const placeholder = `[${label}_${counts[label]}]`;
        items.push({ label, original, placeholder });
        redactedText = redactedText.replace(original, placeholder);
      }
    }
    return { redactedText, items };
  };
  return { calls, redactOne };
}

test("each text is redacted on its own and placeholders are shared across all of them", async () => {
  const { calls, redactOne } = fakeRedact({ "Pérez's": "SURNAME", Pérez: "SURNAME", Ana: "GIVEN_NAME", Bob: "GIVEN_NAME", "ana@x.com": "EMAIL" });
  const out = await redactTexts({ texts: ["Bob met Ana and Ana again", "Ana Pérez's mail is ana@x.com", "", "ana pérez"] }, redactOne);
  expect(out.texts).toEqual(["[GIVEN_NAME_2] met [GIVEN_NAME_1] and [GIVEN_NAME_1] again", "[GIVEN_NAME_1] [SURNAME_1] mail is [EMAIL_1]", "", "ana pérez"]);
  expect(calls).toEqual(["Bob met Ana and Ana again", "Ana Pérez's mail is ana@x.com", "ana pérez"]); // blank text is not sent
});

test("a value differing only in case or punctuation keeps its placeholder", async () => {
  const { redactOne } = fakeRedact({ "Ana,": "GIVEN_NAME", ANA: "GIVEN_NAME" });
  const out = await redactTexts({ texts: ["Ana, hi", "ANA"] }, redactOne);
  expect(out.texts).toEqual(["[GIVEN_NAME_1] hi", "[GIVEN_NAME_1]"]);
});

test("the input is validated", async () => {
  const { redactOne } = fakeRedact({});
  await expect(redactTexts({ texts: "x" }, redactOne)).rejects.toThrow();
  await expect(redactTexts({ texts: [], min_confidence: 2 }, redactOne)).rejects.toThrow();
});
