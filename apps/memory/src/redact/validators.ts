/** Port of packages/vulcanus-redact/src/vulcanus_redact/validators.py — checksum validators. */

export function digits(s: string): number[] {
  return s.split("").filter((c) => c >= "0" && c <= "9").map((c) => Number(c));
}

function wsum(d: number[], w: number[]): number {
  return d.reduce((sum, v, i) => sum + v * (w[i] ?? 0), 0);
}

function dayOk(d: number[], i: number): boolean {
  const v = d[i]! * 10 + d[i + 1]!;
  return v >= 1 && v <= 31;
}

function monthOk(d: number[], i: number): boolean {
  const v = d[i]! * 10 + d[i + 1]!;
  return v >= 1 && v <= 12;
}

export function luhn(d: number[]): boolean {
  let total = 0;
  const parity = d.length % 2;
  for (let i = 0; i < d.length; i++) {
    let v = d[i]!;
    if (i % 2 === parity) {
      v *= 2;
      if (v > 9) v -= 9;
    }
    total += v;
  }
  return total % 10 === 0;
}

export function luhnCard(s: string): boolean {
  const d = digits(s);
  return d.length >= 13 && d.length <= 19 && luhn(d);
}

export function imei(s: string): boolean {
  const d = digits(s);
  return d.length === 15 && luhn(d);
}

export function sePersonnummer(s: string): boolean {
  let d = digits(s);
  if (d.length === 12) d = d.slice(2);
  return d.length === 10 && luhn(d);
}

export const IBAN_LENGTH: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21,
  CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27,
  GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IS: 26, IT: 27,
  JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24, ME: 22,
  MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24,
  RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27, TN: 24, TR: 26, UA: 29, VG: 24, XK: 20,
};

const IBAN_SHAPE = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;

export function ibanTrim(candidate: string): string | null {
  const want = IBAN_LENGTH[candidate.slice(0, 2).toUpperCase()];
  if (want === undefined) return null;
  let seen = 0;
  for (let i = 0; i < candidate.length; i++) {
    if (/[A-Za-z0-9]/.test(candidate[i]!)) {
      seen += 1;
      if (seen === want) return candidate.slice(0, i + 1);
    }
  }
  return null;
}

export function iban(value: string): boolean {
  const s = value.replace(/ /g, "").toUpperCase();
  if (!IBAN_SHAPE.test(s) || s.length !== IBAN_LENGTH[s.slice(0, 2)]) return false;
  let remainder = 0;
  for (const ch of s.slice(4) + s.slice(0, 4)) {
    const n = /[A-Za-z]/.test(ch) ? ch.charCodeAt(0) - 55 : Number(ch);
    for (const digit of String(n)) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

export function abaRouting(v: string): boolean {
  if (v.length !== 9 || !/^\d{9}$/.test(v)) return false;
  const d = digits(v);
  return (3 * (d[0]! + d[3]! + d[6]!) + 7 * (d[1]! + d[4]! + d[7]!) + (d[2]! + d[5]! + d[8]!)) % 10 === 0;
}

const SSN = /^(\d{3})[- ](\d{2})[- ](\d{4})$/;

export function usSsn(v: string): boolean {
  const m = SSN.exec(v);
  if (!m) return false;
  const [, area, group, serial] = m;
  if (area === "000" || area === "666" || (Number(area) >= 900 && Number(area) <= 999)) return false;
  return group !== "00" && serial !== "0000";
}

const BIC = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;

export function bic(v: string): boolean {
  return v === v.toUpperCase() && BIC.test(v) && !["AA", "ZZ"].includes(v.slice(4, 6));
}

const DNI = /^(?:\d{8}|[XYZ]\d{7})[A-Z]$/;

export function esDni(v: string): boolean {
  const s = v.toUpperCase();
  if (!DNI.test(s)) return false;
  const letterMap: Record<string, string> = { X: "0", Y: "1", Z: "2" };
  const number = letterMap[s[0]!] !== undefined ? Number(letterMap[s[0]!]! + s.slice(1, 8)) : Number(s.slice(0, 8));
  return s[s.length - 1] === "TRWAGMYFPDXBNJZSQVHLCKE"[number % 23];
}

export function plPesel(v: string): boolean {
  const d = digits(v);
  if (d.length !== 11 || (10 - wsum(d.slice(0, 10), [1, 3, 7, 9, 1, 3, 7, 9, 1, 3]) % 10) % 10 !== d[10]) return false;
  return 1 <= (d[2]! * 10 + d[3]!) % 20 && (d[2]! * 10 + d[3]!) % 20 <= 12 && dayOk(d, 4);
}

export function nlBsn(v: string): boolean {
  const d = digits(v);
  return d.length === 9 && d.some((x) => x) && (wsum(d.slice(0, 8), [9, 8, 7, 6, 5, 4, 3, 2]) - d[8]!) % 11 === 0;
}

export function bgEgn(v: string): boolean {
  const d = digits(v);
  if (d.length !== 10) return false;
  let check = wsum(d.slice(0, 9), [2, 4, 8, 5, 10, 9, 7, 3, 6]) % 11;
  if (check === 10) check = 0;
  if (check !== d[9]) return false;
  let month = d[2]! * 10 + d[3]!;
  month = month >= 21 && month <= 32 ? month - 20 : month >= 41 && month <= 52 ? month - 40 : month;
  return month >= 1 && month <= 12 && dayOk(d, 4);
}

export function roCnp(v: string): boolean {
  const d = digits(v);
  if (d.length !== 13) return false;
  const check = wsum(d.slice(0, 12), [2, 7, 9, 1, 4, 6, 3, 5, 8, 2, 7, 9]) % 11;
  return (check === 10 ? 1 : check) === d[12] && d[0]! >= 1 && d[0]! <= 9 && monthOk(d, 3) && dayOk(d, 5);
}

export function hrOib(v: string): boolean {
  const d = digits(v);
  if (d.length !== 11) return false;
  let r = 10;
  for (let i = 0; i < 10; i++) {
    r = (r + d[i]!) % 10;
    if (r === 0) r = 10;
    r = (r * 2) % 11;
  }
  return (11 - r) % 10 === d[10];
}

export function eeIsikukood(v: string): boolean {
  const d = digits(v);
  if (d.length !== 11) return false;
  let check = wsum(d.slice(0, 10), [1, 2, 3, 4, 5, 6, 7, 8, 9, 1]) % 11;
  if (check === 10) {
    check = wsum(d.slice(0, 10), [3, 4, 5, 6, 7, 8, 9, 1, 2, 3]) % 11;
    if (check === 10) check = 0;
  }
  return check === d[10];
}

export function grAmka(v: string): boolean {
  const d = digits(v);
  return d.length === 11 && monthOk(d, 2) && luhn(d);
}

export function ptNif(v: string): boolean {
  const d = digits(v);
  if (d.length !== 9 || ![1, 2, 3, 5, 6, 8, 9].includes(d[0]!)) return false;
  const check = 11 - wsum(d.slice(0, 8), [9, 8, 7, 6, 5, 4, 3, 2]) % 11;
  return (check >= 10 ? 0 : check) === d[8];
}

export function frNir(v: string): boolean {
  const d = digits(v);
  if (d.length !== 15 || d[0]! < 1 || d[0]! > 2) return false;
  const key = 97 - Number(d.slice(0, 13).join("")) % 97;
  return d[13]! * 10 + d[14]! === (key === 0 ? 97 : key);
}

export function beRrn(v: string): boolean {
  const d = digits(v);
  if (d.length !== 11) return false;
  const base = Number(d.slice(0, 9).join(""));
  const check = d[9]! * 10 + d[10]!;
  return (97 - base % 97) % 97 === check || (97 - (2_000_000_000 + base) % 97) % 97 === check;
}

export function czRc(v: string): boolean {
  const d = digits(v);
  if (d.length !== 10) return false;
  const month = d[2]! * 10 + d[3]!;
  if (![0, 20, 50, 70].some((offset) => month - offset >= 1 && month - offset <= 12)) return false;
  return Number(d.join("")) % 11 === 0;
}

export function siEmso(v: string): boolean {
  const d = digits(v);
  if (d.length !== 13 || !monthOk(d, 2)) return false;
  const m = wsum(d.slice(0, 12), [7, 6, 5, 4, 3, 2, 7, 6, 5, 4, 3, 2]) % 11;
  const check = m === 0 ? 0 : 11 - m;
  return check !== 10 && check === d[12];
}

export function huAdoazonosito(v: string): boolean {
  const d = digits(v);
  if (d.length !== 10 || d[0] !== 8) return false;
  const check = d.slice(0, 9).reduce((sum, v2, i) => sum + v2 * (i + 1), 0) % 11;
  return check !== 10 && check === d[9];
}

export function lvPk(v: string): boolean {
  const d = digits(v);
  if (d.length !== 11 || d[0] === 3 || !monthOk(d, 2)) return false;
  return (1 - wsum(d.slice(0, 10), [1, 6, 3, 7, 9, 10, 5, 8, 4, 2])) % 11 % 10 === d[10];
}

export function itPiva(v: string): boolean {
  const d = digits(v);
  if (d.length !== 11) return false;
  const odd = d.filter((_, i) => i % 2 === 0 && i < 10).reduce((a, b) => a + b, 0);
  const even = d.filter((_, i) => i % 2 === 1 && i < 10).reduce((a, x) => a + (x * 2 > 9 ? x * 2 - 9 : x * 2), 0);
  return (10 - (odd + even) % 10) % 10 === d[10];
}

export function atSvnr(v: string): boolean {
  const d = digits(v);
  if (d.length !== 10) return false;
  const weights = [3, 7, 9, 0, 5, 8, 4, 2, 1, 6];
  const check = d.reduce((sum, x, i) => (i === 3 ? sum : sum + x * weights[i]!), 0) % 11;
  return check !== 10 && check === d[3];
}

export function plNip(v: string): boolean {
  const d = digits(v);
  if (d.length !== 10) return false;
  const check = wsum(d.slice(0, 9), [6, 5, 7, 2, 3, 4, 5, 6, 7]) % 11;
  return check !== 10 && check === d[9];
}

const PPS = /^(\d{7})([A-W])([A-W]?)$/;
const PPS_LETTERS = "WABCDEFGHIJKLMNOPQRSTUV";

export function iePps(v: string): boolean {
  const m = PPS.exec(v.toUpperCase());
  if (!m) return false;
  let total = m[1]!.split("").reduce((sum, c, i) => sum + Number(c) * (8 - i), 0);
  if (m[3]) total += (m[3]!.charCodeAt(0) - 64) * 9;
  return PPS_LETTERS[total % 23] === m[2];
}

const IT_ODD: Record<string, number> = {
  ...Object.fromEntries("0123456789".split("").map((c, i) => [c, [1, 0, 5, 7, 9, 13, 15, 17, 19, 21][i]!])),
  ...Object.fromEntries("ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c, i) => [c, [1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 11, 3, 6, 8, 12, 14, 16, 10, 22, 25, 24, 23][i]!])),
};
const IT_CF = /^[A-Z0-9]{16}$/;

export function itCodiceFiscale(v: string): boolean {
  const s = v.toUpperCase();
  if (!IT_CF.test(s)) return false;
  let total = 0;
  for (let i = 0; i < 15; i++) {
    total += i % 2 === 0 ? IT_ODD[s[i]!] ?? 0 : /\d/.test(s[i]!) ? Number(s[i]) : s[i]!.charCodeAt(0) - 65;
  }
  return String.fromCharCode(65 + (total % 26)) === s[15];
}

const HETU = /^(\d{6})[-+A-F](\d{3})([0-9A-Y])$/;

export function fiHetu(v: string): boolean {
  const m = HETU.exec(v.replace(/ /g, "").toUpperCase());
  return !!m && "0123456789ABCDEFHJKLMNPRSTUVWXY"[Number(m[1]! + m[2]!) % 31] === m[3];
}

export const NATIONAL_ID: Record<number, Array<(v: string) => boolean>> = {
  9: [nlBsn, ptNif],
  10: [bgEgn, czRc, huAdoazonosito, plNip, atSvnr],
  11: [plPesel, hrOib, grAmka, eeIsikukood, lvPk, beRrn, itPiva],
  13: [roCnp, siEmso],
  15: [frNir],
};

/* --- VAT numbers, one checksum per country (the number without its country prefix) --- */

function full(pattern: string): (n: string) => boolean {
  return (n) => new RegExp(`^${pattern}$`).test(n);
}

function vatAt(n: string): boolean {
  if (!/^U\d{8}$/.test(n)) return false;
  const d = digits(n);
  let s = 4;
  for (let i = 0; i < 7; i++) {
    const x = d[i]! * (i % 2 === 1 ? 2 : 1);
    s += x > 9 ? x - 9 : x;
  }
  return (10 - s % 10) % 10 === d[7];
}

function vatBg(n: string): boolean {
  if (/^\d{9}$/.test(n)) {
    const d = digits(n);
    let s = d.slice(0, 8).reduce((sum, v, i) => sum + v * (i + 1), 0) % 11;
    if (s === 10) {
      s = d.slice(0, 8).reduce((sum, v, i) => sum + v * (i + 3), 0) % 11;
      if (s === 10) s = 0;
    }
    return s === d[8];
  }
  return /^\d{10}$/.test(n) && bgEgn(n);
}

function vatCy(n: string): boolean {
  if (!/^\d{8}[A-Z]$/.test(n)) return false;
  const translate = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21];
  const d = digits(n);
  const s = d.slice(0, 8).reduce((sum, v, i) => sum + (i % 2 === 0 ? translate[v]! : v), 0);
  return String.fromCharCode(65 + (s % 26)) === n[8];
}

function vatCz(n: string): boolean {
  if (/^\d{8}$/.test(n)) {
    const d = digits(n);
    const s = d.slice(0, 7).reduce((sum, v, i) => sum + v * (8 - i), 0) % 11;
    return (11 - s) % 10 === d[7];
  }
  return /^\d{10}$/.test(n) && czRc(n);
}

function vatDe(n: string): boolean {
  if (!/^\d{9}$/.test(n)) return false;
  const d = digits(n);
  let p = 10;
  for (let i = 0; i < 8; i++) {
    let s = (d[i]! + p) % 10;
    if (s === 0) s = 10;
    p = (s * 2) % 11;
  }
  return (11 - p) % 10 === d[8];
}

function vatEl(n: string): boolean {
  if (!/^\d{9}$/.test(n)) return false;
  const d = digits(n);
  const s = d.slice(0, 8).reduce((sum, v, i) => sum + v * (1 << (8 - i)), 0) % 11;
  return (s < 10 ? s : 0) === d[8];
}

function vatFi(n: string): boolean {
  if (!/^\d{8}$/.test(n)) return false;
  const d = digits(n);
  const s = wsum(d.slice(0, 7), [7, 9, 10, 5, 8, 4, 2]) % 11;
  return s !== 1 && (s === 0 ? 0 : 11 - s) === d[7];
}

function vatFr(n: string): boolean {
  if (!/^\d{11}$/.test(n)) return false;
  const siren = n.slice(2);
  const d = digits(siren);
  let total = 0;
  for (let i = 0; i < d.length; i++) {
    const x = d[d.length - 1 - i]! * (i % 2 === 1 ? 2 : 1);
    total += x > 9 ? x - 9 : x;
  }
  return total % 10 === 0 && Number(n.slice(0, 2)) === (12 + 3 * (Number(siren) % 97)) % 97;
}

function vatIe(n: string): boolean {
  return iePps(n);
}

function vatLt(n: string): boolean {
  if (!/^\d{9}$|^\d{12}$/.test(n)) return false;
  const d = digits(n);
  const k = d.length;
  let s = d.slice(0, k - 1).reduce((sum, v, i) => sum + v * ((i % 9) + 1), 0) % 11;
  if (s === 10) {
    s = d.slice(0, k - 1).reduce((sum, v, i) => sum + v * ((i % 9) + 3), 0) % 11;
    if (s === 10) s = 0;
  }
  return s === d[k - 1];
}

function vatRo(n: string): boolean {
  if (!/^\d{2,10}$/.test(n)) return false;
  const body = n.slice(0, -1);
  const weights = [7, 5, 3, 2, 1, 7, 5, 3, 2].slice(-body.length);
  const s = body.split("").reduce((sum, c, i) => sum + Number(c) * weights[i]!, 0) * 10 % 11;
  return (s === 10 ? 0 : s) === Number(n[n.length - 1]);
}

function vatSe(n: string): boolean {
  if (!/^\d{10}01$/.test(n)) return false;
  const d = digits(n).slice(0, 10);
  let total = 0;
  for (let i = 0; i < 10; i++) {
    const x = d[i]! * (i % 2 === 0 ? 2 : 1);
    total += x > 9 ? x - 9 : x;
  }
  return total % 10 === 0;
}

function vatSi(n: string): boolean {
  if (!/^\d{8}$/.test(n)) return false;
  const d = digits(n);
  const check = 11 - wsum(d.slice(0, 7), [8, 7, 6, 5, 4, 3, 2]) % 11;
  return check !== 10 && (check === 11 ? 0 : check) === d[7];
}

export const VAT: Record<string, (n: string) => boolean> = {
  AT: vatAt,
  BE: (n) => /^0\d{9}$/.test(n) && 97 - Number(n.slice(0, 8)) % 97 === Number(n.slice(-2)),
  BG: vatBg,
  CY: vatCy,
  CZ: vatCz,
  DE: vatDe,
  DK: (n) => /^\d{8}$/.test(n) && wsum(digits(n), [2, 7, 6, 5, 4, 3, 2, 1]) % 11 === 0,
  EE: (n) => /^\d{9}$/.test(n) && (10 - wsum(digits(n).slice(0, 8), [3, 7, 1, 3, 7, 1, 3, 7]) % 10) % 10 === digits(n)[8]!,
  EL: vatEl,
  ES: full("[A-Z0-9]\\d{7}[A-Z0-9]"),
  FI: vatFi,
  FR: vatFr,
  HR: hrOib,
  HU: (n) => /^\d{8}$/.test(n) && (10 - wsum(digits(n).slice(0, 7), [9, 7, 3, 1, 9, 7, 3]) % 10) % 10 === digits(n)[7]!,
  IE: vatIe,
  IT: itPiva,
  LT: vatLt,
  LU: (n) => /^\d{8}$/.test(n) && Number(n.slice(0, 6)) % 89 === Number(n.slice(-2)),
  LV: full("\\d{11}"),
  MT: (n) => /^\d{8}$/.test(n) && (37 - wsum(digits(n).slice(0, 6), [3, 4, 6, 7, 8, 9]) % 37) % 37 === Number(n.slice(-2)),
  NL: full("\\d{9}B\\d{2}"),
  PL: plNip,
  PT: ptNif,
  RO: vatRo,
  SE: vatSe,
  SI: vatSi,
  SK: (n) => /^\d{10}$/.test(n) && Number(n) % 11 === 0,
};
VAT.GR = VAT.EL!;

/* for these countries a VAT number has no checksum, so only the shape is checked and a nearby word is required */
export const VAT_SHAPE_ONLY = new Set(["ES", "LV", "NL"]);
