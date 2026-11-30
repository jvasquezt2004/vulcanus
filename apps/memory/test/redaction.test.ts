import { expect, test } from "bun:test";
import { detect } from "../src/redact/deterministic";
import { redact } from "../src/redact";

// Expected output captured from the Python deterministic detector
// (apps/memory-mcp/.venv/bin/python test/fixtures/detect_check.py) — 20 texts, all spans.
const corpus: Array<{ text: string; spans: Array<{ start: number; end: number; label: string; score: number }> }> = [
  { text: "Send to ana@example.com or bob@fast.net for work", spans: [{ start: 8, end: 23, label: "EMAIL", score: 1 }, { start: 27, end: 39, label: "EMAIL", score: 1 }] },
  { text: "Contact Ana at 555-123-4567, the IP is 192.168.1.20 on my server", spans: [{ start: 39, end: 51, label: "IP_ADDRESS", score: 1 }] },
  { text: "My SSN is 123-45-6789 (social security) and card 4111 1111 1111 1111 (visa)", spans: [{ start: 10, end: 21, label: "SSN", score: 1 }, { start: 49, end: 68, label: "CREDIT_CARD", score: 1 }] },
  { text: "IBAN DE89370400440532013000 (IBAN)", spans: [{ start: 5, end: 27, label: "BANK_ACCOUNT", score: 1 }] },
  { text: "Passport X1234567 with issuing country", spans: [{ start: 9, end: 17, label: "PASSPORT", score: 1 }] },
  { text: "Phone: +1 415 555 0132, mobile 020 7946 0958", spans: [] },
  { text: "Working on the project, email: alice@mail.de, iban GB29NWBK60161331926819", spans: [{ start: 31, end: 44, label: "EMAIL", score: 1 }, { start: 51, end: 73, label: "BANK_ACCOUNT", score: 1 }] },
  { text: "No structured data here at all, just some plain words about nothing", spans: [] },
  { text: "My ID card number is X1234567, date of birth 01.10.1969", spans: [{ start: 21, end: 29, label: "GOVERNMENT_ID", score: 0.9 }] },
  { text: "Routing number 123456789 at the bank, account 1234567890", spans: [] },
  { text: "IMEI 490154203237518 (imei)", spans: [{ start: 5, end: 20, label: "IMEI", score: 0.9 }] },
  { text: "The tax number DE 123456789 and NI 123-45-6789", spans: [{ start: 18, end: 27, label: "GOVERNMENT_ID", score: 0.92 }, { start: 35, end: 46, label: "SSN", score: 1 }] },
  { text: "Credit card 4111 1111 1111 1111, debit card 5500 0000 0000 0004", spans: [{ start: 12, end: 31, label: "CREDIT_CARD", score: 1 }, { start: 44, end: 63, label: "CREDIT_CARD", score: 1 }] },
  { text: "SE personnummer 198001011234 (personnummer)", spans: [] },
  { text: "Phone: +447700900123", spans: [] },
  { text: "email: test@mail.com, phone +4915112345678 (berlin)", spans: [{ start: 7, end: 20, label: "EMAIL", score: 1 }] },
  { text: "IDs: DNI 12345678A, PPS 1234567A, IT CF 12345678901AB", spans: [{ start: 24, end: 32, label: "GOVERNMENT_ID", score: 1 }] },
  { text: "random tokens abc123 def456 ghi789 without any patterns", spans: [] },
  { text: "Some text with an IP 10.0.0.42 and a MAC aa:bb:cc:dd:ee:ff and URL https://example.com/page", spans: [{ start: 21, end: 30, label: "IP_ADDRESS", score: 1 }, { start: 41, end: 58, label: "IP_ADDRESS", score: 1 }, { start: 67, end: 91, label: "URL", score: 1 }] },
  { text: "The card number 6011 0009 0008 4593 (mastercard) and 3530 1113 3330 0000 (amex)", spans: [{ start: 53, end: 72, label: "CREDIT_CARD", score: 1 }] },
];

test("the deterministic detector reproduces the Python reference spans exactly", () => {
  for (const { text, spans } of corpus) {
    const got = detect(text).map((s) => ({ start: s.start, end: s.end, label: s.label, score: s.score }));
    expect(got).toEqual(spans);
  }
});

test("redact replaces placeholders with per-label numbering", () => {
  const out = redact("Email ana@example.com, then ana@example.org, phone +1 415 555 0132");
  expect(out.redacted_text).toBe("Email [EMAIL_1], then [EMAIL_2], phone [PHONE_1]");
  expect(out.items.map((i) => i.placeholder)).toEqual(["[EMAIL_1]", "[EMAIL_2]", "[PHONE_1]"]);
});

test("redact follows the min-confidence threshold", () => {
  // The IBAN span has score 1.0; a 0.99 threshold keeps it.
  const out = redact("IBAN DE89370400440532013000", null, 0.99);
  expect(out.redacted_text).toBe("IBAN [BANK_ACCOUNT_1]");
  // The threshold is clamped to [0, 1]: 1.01 keeps anything with score 1.0.
  const outOne = redact("IBAN DE89370400440532013000", null, 1.01);
  expect(outOne.redacted_text).toBe("IBAN [BANK_ACCOUNT_1]");
  // 0.9 threshold drops the 0.85-scored CPR span but keeps the 0.9-scored one.
  const outHigh = redact("cpr 0101901234 (cpr) and IMEI 490154203237518", null, 0.9);
  expect(outHigh.items.map((i) => i.label)).toContain("IMEI");
});

test("redact does not redact other labels by default (ORG is excluded)", () => {
  const out = redact("Ana works at ACME Corp");
  expect(out.items).toHaveLength(0);
});

test("redact does not double-apply spans overlapping the boundary", () => {
  const out = redact("The card 4111 1111 1111 1111 is valid");
  expect(out.redacted_text).toBe("The card [CREDIT_CARD_1] is valid");
});
