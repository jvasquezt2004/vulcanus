/** Port of packages/vulcanus-redact/src/vulcanus_redact/deterministic.py — pattern-based detection of structured personal data. */
import {
  digits,
  luhnCard,
  iban,
  ibanTrim,
  abaRouting,
  usSsn,
  bic,
  esDni,
  NATIONAL_ID,
  itCodiceFiscale,
  fiHetu,
  iePps,
  imei,
  sePersonnummer,
  VAT,
  VAT_SHAPE_ONLY,
} from "./validators";
import type { Span } from "./spans";
import { isWordChar } from "./spans";

/** labels whose spans the model never overrides */
export const OWNED = new Set([
  "EMAIL",
  "URL",
  "IP_ADDRESS",
  "CREDIT_CARD",
  "SSN",
  "BANK_ACCOUNT",
  "ROUTING_NUMBER",
  "TAX_ID",
  "GOVERNMENT_ID",
  "PASSPORT",
  "DRIVERS_LICENSE",
  "IMEI",
]);

const rx = (pattern: string, ci = false): RegExp => new RegExp(pattern, ci ? "giu" : "gu");
const rxCtx = (pattern: string, ci = false): RegExp => new RegExp(pattern, ci ? "iu" : "u");

const _EMAIL = rx("(?<![A-Za-z0-9.!#$%&'*+/=?^_`{|}~\\-])([\\p{L}\\p{N}.!#$%&'*+/=?^`{|}~-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,63})(?![A-Za-z0-9-])");
const _URL = rx("\\b((?:https?://|ftp://|www\\.)[^\\s<>()\\[\\]{}\"']{3,})", true);
const _IPV4 = rx("(?<![\\d.])(?:\\d{1,3}\\.){3}\\d{1,3}(?!\\d)(?!\\.\\d)");
const _IPV6 = rx("(?<![\\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\\w:])", true);
const _MAC = rx("(?<![0-9a-f])(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}(?![0-9a-f])", true);
const _CARD = rx("(?<!\\d)(?:\\d[ -]?){13,19}(?!\\d)");
const _IBAN = rx("\\b[A-Z]{2}\\d{2}(?:[ ]?[A-Z0-9]){11,30}\\b", true);
const _BIC = rx("\\b[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?\\b");
const _SSN = rx("(?<!\\d)(\\d{3})[- ](\\d{2})[- ](\\d{4})(?!\\d)");
const _ROUTING = rx("(?<!\\d)\\d{9}(?!\\d)");
const _ES_DNI = rx("(?<![A-Z0-9])(?:\\d{8}|[XYZ]\\d{7})[A-Z](?![A-Z0-9])", true);
const _NATIONAL_ID = rx("(?<![A-Za-z0-9])\\d[\\d .\\-]{7,17}\\d(?![A-Za-z0-9])");
const _IT_CF = rx("(?<![A-Za-z0-9])[A-Z]{6}\\d{2}[A-Z]\\d{2}[A-Z]\\d{3}[A-Z](?![A-Za-z0-9])", true);
const _FI_HETU = rx("(?<![A-Za-z0-9])\\d{6}[-+A-F]\\d{3}[0-9A-Y](?![A-Za-z0-9])");
const _DK_CPR = rx("(?<!\\d)\\d{6}[- ]?\\d{4}(?!\\d)");
const _VAT = rx("(?<![A-Za-z0-9])(AT|BE|BG|CY|CZ|DE|DK|EE|EL|GR|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK)\\s?([0-9A-Za-z]{5,14})(?![A-Za-z0-9])");
const _IMEI = rx("(?<!\\d)\\d{15}(?!\\d)");
const _SE_PN = rx("(?<!\\d)((?:\\d{2})?\\d{6})[-+](\\d{4})(?!\\d)");
const _PASSPORT_VALUE = rx("(?<![A-Za-z0-9])[A-Z0-9]{6,9}(?![A-Za-z0-9])");
const _IE_PPS = rx("(?<![A-Za-z0-9])\\d{7}[A-Za-z]{1,2}(?![A-Za-z0-9])");
const _PL_DL = rx("(?<![0-9/])\\d{5}/\\d{2}/\\d{4,7}(?![0-9/])");
const _CONTEXT_DIGITS = rx("(?<![A-Za-z0-9])\\d{7,12}(?![A-Za-z0-9])");
const _PHONE_INTL = rx("(?<!\\w)\\+\\d{1,3}[ .-]?(?:\\(?\\d{1,5}\\)?[ .-]?){1,5}\\d{2,5}(?!\\w)");
const _PHONE = rx("(?<!\\w)(?:\\+?\\d{1,3}[ .-]?)?(?:\\(?\\d{2,5}\\)?[ .-]?){2,5}\\d{2,5}(?!\\w)");

const _DL_KEYWORD = rx(
  "(?<![\\p{L}\\p{N}])(driving licen[cs]e|driver'?s? licen[cs]e|licence number|permis de conduire|permis de conduite|f[uü]hrerschein|fahrerlaubnis(?:nummer)?|patente(?: di guida)?|numero patente|prawo jazdy|rijbewijs(?:nummer)?|(?:carn[eé]|permiso) de conducir|carta de condu[cç][aã]o|k[oö]rkort(?:snummer)?|k[oø]rekort|ajokortti|vezet[oő]i enged[eé]ly|[rř]idi[cč]sk[\\p{L}]* pr[uů]kaz[\\p{L}]*|vodi[cč]sk[\\p{L}]* preukaz[\\p{L}]*|permis de conducere|voza[cč]k[au] dozvol[ae]|vozni[sš]ko dovoljenje|vairuotojo pa[zž]ym[eė]jimas|vad[iī]t[aā]ja apliec[iī]ba|juhiluba|licenzja tas-sewqan)(?:[\\s.:\\-]*(?:nr|no|nummer|number|num[eé]ro|n[°º])\\.?)?",
  true,
);
const _DL_VALUE = rx("^[^A-Z0-9\\n]{0,14}?([A-Z0-9](?:[A-Z0-9]|[ .\\-/](?=[A-Z0-9])){4,24})");
const _DOC_KEYWORD = rx(
  "\\b(passport|passeport|reisepass|pasaporte|passaporto|paspoort|national id|identity card|id card|identity number|identification number|id number|id no|personalausweis|ausweisnummer|ausweis|carte d.identit[eé]|documento de identidad|documento di identit[aà]|carta d.identit[aà]|identiteitskaart|n[uú]mero de identificaci[oó]n|de identifica[cç][aã]o|c[eé]dula)",
  true,
);
const _DOC_VALUE = rx("^[^A-Z0-9\\n]{0,18}?([A-Z0-9](?:[A-Z0-9]|[ .\\-/](?=[A-Z0-9])){4,44})");
const _PASSPORT_KEYWORD = rxCtx("^(passport|passeport|reisepass|pasaporte|passaporto|paspoort)", true);

const _IP_CTX = rxCtx("\\b(?:ip|ipv4|ipv6|address|addr|host|server|node|endpoint|cidr)\\b|地址", true);
const _ROUTING_CTX = rxCtx("\\b(?:routing|aba|bank|wire|ach)\\b", true);
const _SSN_CTX = rxCtx("\\b(?:ssn|social security|social insurance|social number|sin|seguridad social)\\b|社保|社会保障|사회보장", true);
const _TAX_CTX = rxCtx("\\b(?:tax|taxnum|tax number|tax identification|tin|vat|npwp)\\b|税号|税|세금", true);
const _GOV_CTX = rxCtx("\\b(?:national id|identity card|id card|government id|nric|fin|dni|nie|cpf|cnpj|passport)\\b|身份证|주민등록", true);
const _NATIONAL_CTX = rxCtx(
  "(?<![\\p{L}\\p{N}])(?:id|ident\\w*|national|personal (?:id|number|code)|pesel|bsn|burgerservice\\w*|egn|ЕГН|cnp|oib|amka|ΑΜΚΑ|isikukood|henkilötunnus|hetu|codice fiscale|rodné|personnummer|personas kods|asmens kodas|emšo|emso|matricule|rijksregister\\w*|steuer\\w*|dni|nie|nif|nir|insee|sécu\\w*|sécurité sociale|secu\\w*|rodn[eé]|ad[oó]azonos[ií]t[oó]|ad[oó]sz[aá]m|cpr|nip|partita iva|p\\.?\\s?iva|iva|vat|svnr|sozialversicherung\\w*|pps\\w*|tax|fiscal\\w*|social|seguridad)(?![\\p{L}\\p{N}])",
  true,
);
const _VAT_CTX = rxCtx(
  "(?<![\\p{L}\\p{N}])(?:vat|ust[- ]?id\\w*|umsatzsteuer|tva|iva|partita iva|btw|moms|alv|dph|di[cč]|pvn|pvm|dds|nip|nif|cif|[aá]fa|arvonlis\\w*|fiscal\\w*|tax)(?![\\p{L}\\p{N}])|ΑΦΜ|ФДС",
  true,
);
const _IMEI_CTX = rxCtx("\\bimei\\b", true);
const _SE_PN_CTX = rxCtx("\\b(?:personnummer|person\\s*number|födelsenummer|personnr)\\b", true);
const _PASSPORT_CTX = rxCtx("\\b(?:passport|passeport|reisepass|pasaporte|passaporto|paspoort)\\b", true);
const _PPS_CTX = rxCtx("\\b(?:pps|ppsn|personal\\s*public\\s*service)\\b", true);
const _CPR_CTX = rxCtx("\\bcpr\\b", true);
const _BIC_BEFORE = rxCtx("(?:swift\\s*[-/]?\\s*bic|swift\\s+code|bic(?:\\s+code)?)\\s*[:#=(\\[]?\\s*$", true);
const _CARD_CTX = rxCtx(
  "\\b(?:credit\\s*card|debit\\s*card|payment\\s*card|bank\\s*card|card\\s*(?:number|no|num|info|ending|on file)|card\\s*(?:charged|debited)|charged?\\s*(?:my\\s*|the\\s*)?card|\\bcard\\b|visa|mastercard|master\\s*card|maestro|amex|american\\s*express|discover|diners|tarjeta|carte bancaire|kreditkarte|carta di credito|cartão)\\b|信用卡|银行卡|カード|카드",
  true,
);
const _PHONE_CTX = rxCtx(
  "\\b(?:phone|mobile|tel(?:ephone)?|cell|call(?:\\s*me)?|fax|whatsapp|sms|contact number|phone number|telefon(?:ní|nummer|szám|o|oon)?|teléfono|téléphone|telepon|mobil(?:e|ni|telefon)?|gsm|tlf|zavolejte|zadzwoń|appelez|appeler|téléphonez|chiamare|chiami|chiama|llame|llamar|llamada|ligue|ligar|bel(?:len)?|hívja|hívjon|sunați|sună|ring|ringa|nazovite|καλέστε|τηλέφωνο|телефон)\\b|电话|電話|연락처|전화",
  true,
);

const _IPV4_SHAPE = /^(\d{1,3}\.){3}\d{1,3}$/;
const _IPV6_SHAPE = /^[0-9a-f:]+$/i;

function hasContext(pattern: RegExp, text: string, start: number, end: number, window = 48): boolean {
  return pattern.test(text.slice(Math.max(0, start - window), Math.min(text.length, end + window)));
}

function before(pattern: RegExp, text: string, start: number, window = 64): boolean {
  return pattern.test(text.slice(Math.max(0, start - window), start));
}

function isIp(value: string): boolean {
  if (_IPV4_SHAPE.test(value)) {
    return value.split(".").every((part) => Number(part) <= 255);
  }
  if (_IPV6_SHAPE.test(value) && value.includes(":") && value !== ":" && value !== "::") {
    return value.split("::").length - 1 <= 1;
  }
  return false;
}

function keywordValue(text: string, keyword: RegExpExecArray, value: RegExp): { chars: string; start: number; end: number } | null {
  const tail = text.slice(keyword.index! + keyword[0].length);
  value.lastIndex = 0;
  const match = value.exec(tail);
  if (!match) return null;
  const group1 = match[1]!;
  const start = keyword.index! + keyword[0].length + tail.indexOf(group1);
  let end = start + group1.length;
  let chars = group1;
  while (
    chars.length >= 2 &&
    "a" <= chars[chars.length - 1]! &&
    chars[chars.length - 1]! <= "z" &&
    chars[chars.length - 2] === " " &&
    end < text.length &&
    "a" <= text[end]! &&
    text[end]! <= "z"
  ) {
    chars = chars.slice(0, -2);
    end -= 2;
  }
  return { chars, start, end };
}

function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))) {
    if (!out.length || s.start >= out[out.length - 1]!.end) {
      out.push(s);
    } else {
      const previous = out[out.length - 1]!;
      const longer = s.end - s.start;
      const previousLen = previous.end - previous.start;
      if (longer > previousLen || (longer === previousLen && s.score > previous.score)) out[out.length - 1] = s;
    }
  }
  return out;
}

function findAll(re: RegExp, text: string, cb: (m: RegExpExecArray) => void): void {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    cb(m);
    if (m[0].length === 0) re.lastIndex++;
  }
}

export function detect(text: string, enabled: Set<string> | null = null): Span[] {
  enabled = enabled ?? OWNED;
  const spans: Span[] = [];

  const add = (start: number, end: number, label: string, score = 1.0): void => {
    if (start < end) spans.push({ start, end, label, score });
  };

  findAll(_EMAIL, text, (m) => {
    const start = m.index + m[0].indexOf(m[1]!);
    add(start, start + m[1]!.length, "EMAIL");
  });
  findAll(_URL, text, (m) => {
    const start = m.index + m[0].indexOf(m[1]!);
    if (start > 0 && text[start - 1] === "@") return;
    add(start, start + m[1]!.length, "URL");
  });
  findAll(_IPV4, text, (m) => {
    if (isIp(m[0]) && hasContext(_IP_CTX, text, m.index, m.index + m[0].length, 40)) add(m.index, m.index + m[0].length, "IP_ADDRESS");
  });
  findAll(_IPV6, text, (m) => {
    if (m[0] !== ":" && m[0] !== "::" && isIp(m[0]) && hasContext(_IP_CTX, text, m.index, m.index + m[0].length, 40)) add(m.index, m.index + m[0].length, "IP_ADDRESS");
  });
  findAll(_MAC, text, (m) => add(m.index, m.index + m[0].length, "IP_ADDRESS"));
  findAll(_CARD, text, (m) => {
    const digitsOnly = m[0].split("").filter((c) => c >= "0" && c <= "9");
    if (new Set(digitsOnly).size <= 1) return;
    if (luhnCard(m[0]) && _CARD_CTX.test(text.slice(Math.max(0, m.index - 56), m.index))) {
      let end = m.index + m[0].length;
      while (end > m.index && " -.".includes(text[end - 1]!)) end -= 1;
      add(m.index, end, "CREDIT_CARD");
    }
  });
  findAll(_IBAN, text, (m) => {
    const candidate = ibanTrim(m[0]) ?? m[0];
    const end = m.index + candidate.length;
    if (isWordChar(text, end)) return;
    if (iban(candidate)) add(m.index, end, "BANK_ACCOUNT");
  });
  findAll(_BIC, text, (m) => {
    if (bic(m[0]) && before(_BIC_BEFORE, text, m.index, 64)) add(m.index, m.index + m[0].length, "BANK_ACCOUNT");
  });
  findAll(_ES_DNI, text, (m) => {
    if (esDni(m[0]) && hasContext(_GOV_CTX, text, m.index, m.index + m[0].length, 56)) add(m.index, m.index + m[0].length, "GOVERNMENT_ID");
  });
  findAll(_NATIONAL_ID, text, (m) => {
    const validators = NATIONAL_ID[digits(m[0]).length] ?? [];
    if (validators.some((check) => check(m[0])) && hasContext(_NATIONAL_CTX, text, m.index, m.index + m[0].length, 64)) {
      add(m.index, m.index + m[0].length, "GOVERNMENT_ID", 0.92);
    }
  });
  findAll(_IT_CF, text, (m) => {
    if (itCodiceFiscale(m[0])) add(m.index, m.index + m[0].length, "GOVERNMENT_ID", 0.95);
  });
  findAll(_FI_HETU, text, (m) => {
    if (fiHetu(m[0])) add(m.index, m.index + m[0].length, "GOVERNMENT_ID", 0.95);
  });
  findAll(_DK_CPR, text, (m) => {
    const d = digits(m[0]);
    if (d.length >= 10 && 1 <= d[0]! * 10 + d[1]! && d[0]! * 10 + d[1]! <= 31 && 1 <= d[2]! * 10 + d[3]! && d[2]! * 10 + d[3]! <= 12 && before(_CPR_CTX, text, m.index, 40)) {
      add(m.index, m.index + m[0].length, "GOVERNMENT_ID", 0.85);
    }
  });
  findAll(_VAT, text, (m) => {
    const country = m[1]!;
    const number = m[2]!.replace(/ /g, "").toUpperCase();
    const check = VAT[country];
    if (check && check(number) && (!VAT_SHAPE_ONLY.has(country) || hasContext(_VAT_CTX, text, m.index, m.index + m[0].length, 40))) {
      add(m.index, m.index + m[0].length, "TAX_ID", 0.95);
    }
  });
  findAll(_IMEI, text, (m) => {
    if (imei(m[0]) && hasContext(_IMEI_CTX, text, m.index, m.index + m[0].length, 32)) add(m.index, m.index + m[0].length, "IMEI", 0.9);
  });
  findAll(_SSN, text, (m) => {
    if (usSsn(m[0]) || hasContext(_SSN_CTX, text, m.index, m.index + m[0].length)) add(m.index, m.index + m[0].length, "SSN");
  });
  findAll(_SE_PN, text, (m) => {
    if (sePersonnummer(m[0]) || before(_SE_PN_CTX, text, m.index, 40)) add(m.index, m.index + m[0].length, "GOVERNMENT_ID");
  });
  findAll(_PASSPORT_VALUE, text, (m) => {
    if (/[0-9]/.test(m[0]) && before(_PASSPORT_CTX, text, m.index, 32)) add(m.index, m.index + m[0].length, "PASSPORT");
  });
  findAll(_DL_KEYWORD, text, (m) => {
    const found = keywordValue(text, m, _DL_VALUE);
    if (found && found.chars.split("").filter((c) => /[A-Za-z0-9]/.test(c)).length >= 5) {
      add(found.start, found.end, "DRIVERS_LICENSE", 0.9);
    }
  });
  findAll(_PL_DL, text, (m) => add(m.index, m.index + m[0].length, "DRIVERS_LICENSE", 0.9));
  findAll(_DOC_KEYWORD, text, (m) => {
    const found = keywordValue(text, m, _DOC_VALUE);
    if (found && /[0-9]/.test(found.chars) && found.chars.split("").filter((c) => /[A-Za-z0-9]/.test(c)).length >= 6) {
      const passport = _PASSPORT_KEYWORD.test(m[1]!);
      add(found.start, found.end, passport ? "PASSPORT" : "GOVERNMENT_ID", 0.9);
    }
  });
  findAll(_IE_PPS, text, (m) => {
    if (iePps(m[0]) || hasContext(_PPS_CTX, text, m.index, m.index + m[0].length, 32)) add(m.index, m.index + m[0].length, "GOVERNMENT_ID");
  });
  findAll(_CONTEXT_DIGITS, text, (m) => {
    const count = digits(m[0]).length;
    const beforeText = text.slice(Math.max(0, m.index - 56), m.index);
    if (count >= 7 && count <= 12 && _SSN_CTX.test(beforeText) && !_TAX_CTX.test(beforeText)) {
      add(m.index, m.index + m[0].length, "SSN", 0.9);
    }
  });
  findAll(_ROUTING, text, (m) => {
    if (abaRouting(m[0]) && hasContext(_ROUTING_CTX, text, m.index, m.index + m[0].length)) add(m.index, m.index + m[0].length, "ROUTING_NUMBER");
  });
  findAll(_PHONE_INTL, text, (m) => {
    if (digits(m[0]).length >= 8 && digits(m[0]).length <= 15) add(m.index, m.index + m[0].length, "PHONE", 0.92);
  });
  findAll(_PHONE, text, (m) => {
    const count = digits(m[0]).length;
    const grouped = /[ .-]/.test(m[0]);
    if (_PHONE_CTX.test(text.slice(Math.max(0, m.index - 56), m.index)) && (count >= 9 && count <= 15 || (count >= 7 && count <= 8 && grouped))) {
      add(m.index, m.index + m[0].length, "PHONE", 0.88);
    }
  });

  return merge(spans).filter((s) => enabled!.has(s.label));
}
