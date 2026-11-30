import { detect } from '/Users/alonso/Code/Personal/vulcanus/apps/memory/src/redact/deterministic.ts';
import fs from 'node:fs';
const texts = [
  "Send to ana@example.com or bob@fast.net for work",
  "Contact Ana at 555-123-4567, the IP is 192.168.1.20 on my server",
  "My SSN is 123-45-6789 (social security) and card 4111 1111 1111 1111 (visa)",
  "IBAN DE89370400440532013000 (IBAN)",
  "Passport X1234567 with issuing country",
  "Phone: +1 415 555 0132, mobile 020 7946 0958",
  "Working on the project, email: alice@mail.de, iban GB29NWBK60161331926819",
  "No structured data here at all, just some plain words about nothing",
  "My ID card number is X1234567, date of birth 01.10.1969",
  "Routing number 123456789 at the bank, account 1234567890",
  "IMEI 490154203237518 (imei)",
  "The tax number DE 123456789 and NI 123-45-6789",
  "Credit card 4111 1111 1111 1111, debit card 5500 0000 0000 0004",
  "SE personnummer 198001011234 (personnummer)",
  "Phone: +447700900123",
  "email: test@mail.com, phone +4915112345678 (berlin)",
  "IDs: DNI 12345678A, PPS 1234567A, IT CF 12345678901AB",
  "random tokens abc123 def456 ghi789 without any patterns",
  "Some text with an IP 10.0.0.42 and a MAC aa:bb:cc:dd:ee:ff and URL https://example.com/page",
  "The card number 6011 0009 0008 4593 (mastercard) and 3530 1113 3330 0000 (amex)",
];
for (const text of texts) {
  const spans = detect(text).map((s) => ({ text, spans: [{ start: s.start, end: s.end, label: s.label, score: s.score }] }));
  // flatten: one entry per span is wrong; want one entry per text
}
for (const text of texts) {
  const spans = detect(text).map((s) => ({ start: s.start, end: s.end, label: s.label, score: s.score }));
  console.log(JSON.stringify([{ text, spans }]));
}
