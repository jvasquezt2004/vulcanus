"""Pattern-based detection of structured personal data: emails, URLs, IP addresses, cards,
IBANs, national IDs, tax numbers, passports, driver's licences, phone numbers, IMEIs.

Nothing here is learned. Each recognizer is a pattern, gated by a checksum and/or by words in
the surrounding text ("passport", "IBAN", "tax"...), because a bare pattern such as "9 digits"
matches far too much. The model finds names and addresses; this finds what has a format.
"""

from __future__ import annotations

import regex

from vulcanus.models.redact import validators as v
from vulcanus.models.redact.spans import Span, is_word_char

# labels whose spans the model never overrides
OWNED = {
    "EMAIL", "URL", "IP_ADDRESS", "CREDIT_CARD", "SSN", "BANK_ACCOUNT", "ROUTING_NUMBER", "TAX_ID",
    "GOVERNMENT_ID", "PASSPORT", "DRIVERS_LICENSE", "IMEI",
}  # fmt: skip


def _rx(pattern: str, ci: bool = False) -> regex.Pattern[str]:
    return regex.compile(pattern, regex.IGNORECASE if ci else 0)


# --- shapes ---------------------------------------------------------------------------------------------------
_EMAIL = _rx(r"(?<![A-Za-z0-9.!#$%&'*+/=?^_`{|}~-])([\p{L}\p{N}.!#$%&'*+/=?^`{|}~-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63})(?![A-Za-z0-9-])")
_URL = _rx(r"""\b((?:https?://|ftp://|www\.)[^\s<>()\[\]{}"']{3,})""", ci=True)
_IPV4 = _rx(r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?!\d)(?!\.\d)")
_IPV6 = _rx(r"(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])", ci=True)
_MAC = _rx(r"(?<![0-9a-f])(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}(?![0-9a-f])", ci=True)
_CARD = _rx(r"(?<!\d)(?:\d[ -]?){13,19}(?!\d)")
_IBAN = _rx(r"\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b", ci=True)
_BIC = _rx(r"\b[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?\b")
_SSN = _rx(r"(?<!\d)(\d{3})[- ](\d{2})[- ](\d{4})(?!\d)")
_ROUTING = _rx(r"(?<!\d)\d{9}(?!\d)")
_ES_DNI = _rx(r"(?<![A-Z0-9])(?:\d{8}|[XYZ]\d{7})[A-Z](?![A-Z0-9])", ci=True)
_NATIONAL_ID = _rx(r"(?<![A-Za-z0-9])\d[\d .\-]{7,17}\d(?![A-Za-z0-9])")
_IT_CF = _rx(r"(?<![A-Za-z0-9])[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z](?![A-Za-z0-9])", ci=True)
_FI_HETU = _rx(r"(?<![A-Za-z0-9])\d{6}[-+A-F]\d{3}[0-9A-Y](?![A-Za-z0-9])")
_DK_CPR = _rx(r"(?<!\d)\d{6}[- ]?\d{4}(?!\d)")
_VAT = _rx(r"(?<![A-Za-z0-9])(AT|BE|BG|CY|CZ|DE|DK|EE|EL|GR|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK)\s?([0-9A-Za-z]{5,14})(?![A-Za-z0-9])")
_IMEI = _rx(r"(?<!\d)\d{15}(?!\d)")
_SE_PN = _rx(r"(?<!\d)((?:\d{2})?\d{6})[-+](\d{4})(?!\d)")
_PASSPORT_VALUE = _rx(r"(?<![A-Za-z0-9])[A-Z0-9]{6,9}(?![A-Za-z0-9])")
_IE_PPS = _rx(r"(?<![A-Za-z0-9])\d{7}[A-Za-z]{1,2}(?![A-Za-z0-9])")
_PL_DL = _rx(r"(?<![0-9/])\d{5}/\d{2}/\d{4,7}(?![0-9/])")
_CONTEXT_DIGITS = _rx(r"(?<![A-Za-z0-9])\d{7,12}(?![A-Za-z0-9])")
_PHONE_INTL = _rx(r"(?<!\w)\+\d{1,3}[ .-]?(?:\(?\d{1,5}\)?[ .-]?){1,5}\d{2,5}(?!\w)")
_PHONE = _rx(r"(?<!\w)(?:\+?\d{1,3}[ .-]?)?(?:\(?\d{2,5}\)?[ .-]?){2,5}\d{2,5}(?!\w)")

# a keyword, then a value right after it
_DL_KEYWORD = _rx(
    r"(?<![\p{L}\p{N}])(driving licen[cs]e|driver'?s? licen[cs]e|licence number|permis de conduire|permis de conduite|f[uü]hrerschein|fahrerlaubnis(?:nummer)?|patente(?: di guida)?|numero patente|prawo jazdy|rijbewijs(?:nummer)?|(?:carn[eé]|permiso) de conducir|carta de condu[cç][aã]o|k[oö]rkort(?:snummer)?|k[oø]rekort|ajokortti|vezet[oő]i enged[eé]ly|[rř]idi[cč]sk[\p{L}]* pr[uů]kaz[\p{L}]*|vodi[cč]sk[\p{L}]* preukaz[\p{L}]*|permis de conducere|voza[cč]k[au] dozvol[ae]|vozni[sš]ko dovoljenje|vairuotojo pa[zž]ym[eė]jimas|vad[iī]t[aā]ja apliec[iī]ba|juhiluba|licenzja tas-sewqan)(?:[\s.:\-]*(?:nr|no|nummer|number|num[eé]ro|n[°º])\.?)?",
    ci=True,
)
_DL_VALUE = _rx(r"^[^A-Z0-9\n]{0,14}?([A-Z0-9](?:[A-Z0-9]|[ .\-/](?=[A-Z0-9])){4,24})")
_DOC_KEYWORD = _rx(
    r"\b(passport|passeport|reisepass|pasaporte|passaporto|paspoort|national id|identity card|id card|identity number|identification number|id number|id no|personalausweis|ausweisnummer|ausweis|carte d.identit[eé]|documento de identidad|documento di identit[aà]|carta d.identit[aà]|identiteitskaart|n[uú]mero de identificaci[oó]n|de identifica[cç][aã]o|c[eé]dula)",
    ci=True,
)
_DOC_VALUE = _rx(r"^[^A-Z0-9\n]{0,18}?([A-Z0-9](?:[A-Z0-9]|[ .\-/](?=[A-Z0-9])){4,44})")
_PASSPORT_KEYWORD = _rx(r"^(passport|passeport|reisepass|pasaporte|passaporto|paspoort)", ci=True)

# --- context: words that make a bare number meaningful --------------------------------------------------------
_IP_CTX = _rx(r"\b(?:ip|ipv4|ipv6|address|addr|host|server|node|endpoint|cidr)\b|地址", ci=True)
_ROUTING_CTX = _rx(r"\b(?:routing|aba|bank|wire|ach)\b", ci=True)
_SSN_CTX = _rx(r"\b(?:ssn|social security|social insurance|social number|sin|seguridad social)\b|社保|社会保障|사회보장", ci=True)
_TAX_CTX = _rx(r"\b(?:tax|taxnum|tax number|tax identification|tin|vat|npwp)\b|税号|税|세금", ci=True)
_GOV_CTX = _rx(r"\b(?:national id|identity card|id card|government id|nric|fin|dni|nie|cpf|cnpj|passport)\b|身份证|주민등록", ci=True)
_NATIONAL_CTX = _rx(
    r"(?<![\p{L}\p{N}])(?:id|ident\w*|national|personal (?:id|number|code)|pesel|bsn|burgerservice\w*|egn|ЕГН|cnp|oib|amka|ΑΜΚΑ|isikukood|henkilötunnus|hetu|codice fiscale|rodné|personnummer|personas kods|asmens kodas|emšo|emso|matricule|rijksregister\w*|steuer\w*|dni|nie|nif|nir|insee|sécu\w*|sécurité sociale|secu\w*|rodn[eé]|ad[oó]azonos[ií]t[oó]|ad[oó]sz[aá]m|cpr|nip|partita iva|p\.?\s?iva|iva|vat|svnr|sozialversicherung\w*|pps\w*|tax|fiscal\w*|social|seguridad)(?![\p{L}\p{N}])",
    ci=True,
)
_VAT_CTX = _rx(r"(?<![\p{L}\p{N}])(?:vat|ust[- ]?id\w*|umsatzsteuer|tva|iva|partita iva|btw|moms|alv|dph|di[cč]|pvn|pvm|dds|nip|nif|cif|[aá]fa|arvonlis\w*|fiscal\w*|tax)(?![\p{L}\p{N}])|ΑΦΜ|ФДС", ci=True)
_IMEI_CTX = _rx(r"\bimei\b", ci=True)
_SE_PN_CTX = _rx(r"\b(?:personnummer|person\s*number|födelsenummer|personnr)\b", ci=True)
_PASSPORT_CTX = _rx(r"\b(?:passport|passeport|reisepass|pasaporte|passaporto|paspoort)\b", ci=True)
_PPS_CTX = _rx(r"\b(?:pps|ppsn|personal\s*public\s*service)\b", ci=True)
_CPR_CTX = _rx(r"\bcpr\b", ci=True)
_BIC_BEFORE = _rx(r"(?:swift\s*[-/]?\s*bic|swift\s+code|bic(?:\s+code)?)\s*[:#=(\[]?\s*$", ci=True)
_CARD_CTX = _rx(
    r"\b(?:credit\s*card|debit\s*card|payment\s*card|bank\s*card|card\s*(?:number|no|num|info|ending|on file)|card\s*(?:charged|debited)|charged?\s*(?:my\s*|the\s*)?card|\bcard\b|visa|mastercard|master\s*card|maestro|amex|american\s*express|discover|diners|tarjeta|carte bancaire|kreditkarte|carta di credito|cartão)\b|信用卡|银行卡|カード|카드",
    ci=True,
)
_PHONE_CTX = _rx(
    r"\b(?:phone|mobile|tel(?:ephone)?|cell|call(?:\s*me)?|fax|whatsapp|sms|contact number|phone number|telefon(?:ní|nummer|szám|o|oon)?|teléfono|téléphone|telepon|mobil(?:e|ni|telefon)?|gsm|tlf|zavolejte|zadzwoń|appelez|appeler|téléphonez|chiamare|chiami|chiama|llame|llamar|llamada|ligue|ligar|bel(?:len)?|hívja|hívjon|sunați|sună|ring|ringa|nazovite|καλέστε|τηλέφωνο|телефон)\b|电话|電話|연락처|전화",
    ci=True,
)

_IPV4_SHAPE = regex.compile(r"^(\d{1,3}\.){3}\d{1,3}$")
_IPV6_SHAPE = regex.compile(r"^[0-9a-f:]+$", regex.IGNORECASE)


def _has_context(pattern: regex.Pattern[str], text: str, start: int, end: int, window: int = 48) -> bool:
    return bool(pattern.search(text[max(0, start - window) : min(len(text), end + window)]))


def _before(pattern: regex.Pattern[str], text: str, start: int, window: int = 64) -> bool:
    return bool(pattern.search(text[max(0, start - window) : start]))


def _is_ip(value: str) -> bool:
    if _IPV4_SHAPE.match(value):
        return all(int(part) <= 255 for part in value.split("."))
    if _IPV6_SHAPE.match(value) and ":" in value and value not in (":", "::"):
        return value.count("::") <= 1
    return False


def _keyword_value(text: str, keyword: regex.Match[str], value: regex.Pattern[str]) -> tuple[str, int, int] | None:
    """The value written right after a keyword: (value, start, end). A value that swallowed the
    first letter of a following lowercase word ("... 12345 a b") is cut back."""
    match = value.search(text[keyword.end() :])
    if not match:
        return None
    start, end = keyword.end() + match.start(1), keyword.end() + match.end(1)
    chars = match.group(1)
    while len(chars) >= 2 and chars[-1].isalpha() and chars[-2] == " " and end < len(text) and "a" <= text[end] <= "z":
        chars, end = chars[:-2], end - 2
    return chars, start, end


def detect(text: str, enabled: set[str] | None = None) -> list[Span]:
    """Every structured identifier in `text`, as non-overlapping spans of the `enabled` labels."""
    enabled = OWNED if enabled is None else enabled
    spans: list[Span] = []

    def add(start: int, end: int, label: str, score: float = 1.0) -> None:
        if start < end:
            spans.append(Span(start, end, label, score))

    for m in _EMAIL.finditer(text):
        add(m.start(1), m.end(1), "EMAIL")
    for m in _URL.finditer(text):
        if m.start(1) > 0 and text[m.start(1) - 1] == "@":
            continue
        add(m.start(1), m.end(1), "URL")
    for m in _IPV4.finditer(text):
        if _is_ip(m.group()) and _has_context(_IP_CTX, text, m.start(), m.end(), 40):
            add(m.start(), m.end(), "IP_ADDRESS")
    for m in _IPV6.finditer(text):
        if m.group() not in (":", "::") and _is_ip(m.group()) and _has_context(_IP_CTX, text, m.start(), m.end(), 40):
            add(m.start(), m.end(), "IP_ADDRESS")
    for m in _MAC.finditer(text):
        add(m.start(), m.end(), "IP_ADDRESS")

    for m in _CARD.finditer(text):
        digits = [c for c in m.group() if "0" <= c <= "9"]
        if len(set(digits)) <= 1:
            continue
        if v.luhn_card(m.group()) and _CARD_CTX.search(text[max(0, m.start() - 56) : m.start()]):
            end = m.end()
            while end > m.start() and text[end - 1] in " -.":
                end -= 1
            add(m.start(), end, "CREDIT_CARD")

    for m in _IBAN.finditer(text):
        candidate = v.iban_trim(m.group()) or m.group()
        end = m.start() + len(candidate)
        if is_word_char(text, end):  # re-assert the trailing word boundary after trimming
            continue
        if v.iban(candidate):
            add(m.start(), end, "BANK_ACCOUNT")
    for m in _BIC.finditer(text):
        if v.bic(m.group()) and _before(_BIC_BEFORE, text, m.start(), 64):
            add(m.start(), m.end(), "BANK_ACCOUNT")

    for m in _ES_DNI.finditer(text):
        if v.es_dni(m.group()) and _has_context(_GOV_CTX, text, m.start(), m.end(), 56):
            add(m.start(), m.end(), "GOVERNMENT_ID")
    for m in _NATIONAL_ID.finditer(text):
        validators = v.NATIONAL_ID.get(len(v.digits(m.group())), [])
        if any(check(m.group()) for check in validators) and _has_context(_NATIONAL_CTX, text, m.start(), m.end(), 64):
            add(m.start(), m.end(), "GOVERNMENT_ID", 0.92)
    for m in _IT_CF.finditer(text):
        if v.it_codice_fiscale(m.group()):
            add(m.start(), m.end(), "GOVERNMENT_ID", 0.95)
    for m in _FI_HETU.finditer(text):
        if v.fi_hetu(m.group()):
            add(m.start(), m.end(), "GOVERNMENT_ID", 0.95)
    for m in _DK_CPR.finditer(text):
        d = v.digits(m.group())
        if 1 <= d[0] * 10 + d[1] <= 31 and 1 <= d[2] * 10 + d[3] <= 12 and _before(_CPR_CTX, text, m.start(), 40):
            add(m.start(), m.end(), "GOVERNMENT_ID", 0.85)
    for m in _VAT.finditer(text):
        country, number = m.group(1), m.group(2).replace(" ", "").upper()
        check = v.VAT.get(country)
        if check and check(number) and (country not in v.VAT_SHAPE_ONLY or _has_context(_VAT_CTX, text, m.start(), m.end(), 40)):
            add(m.start(), m.end(), "TAX_ID", 0.95)
    for m in _IMEI.finditer(text):
        if v.imei(m.group()) and _has_context(_IMEI_CTX, text, m.start(), m.end(), 32):
            add(m.start(), m.end(), "IMEI", 0.9)
    for m in _SSN.finditer(text):
        if v.us_ssn(m.group()) or _has_context(_SSN_CTX, text, m.start(), m.end()):
            add(m.start(), m.end(), "SSN")
    for m in _SE_PN.finditer(text):
        if v.se_personnummer(m.group()) or _before(_SE_PN_CTX, text, m.start(), 40):
            add(m.start(), m.end(), "GOVERNMENT_ID")
    for m in _PASSPORT_VALUE.finditer(text):
        if any("0" <= c <= "9" for c in m.group()) and _before(_PASSPORT_CTX, text, m.start(), 32):
            add(m.start(), m.end(), "PASSPORT")

    for m in _DL_KEYWORD.finditer(text):
        found = _keyword_value(text, m, _DL_VALUE)
        if found and sum(c.isalnum() for c in found[0]) >= 5:
            add(found[1], found[2], "DRIVERS_LICENSE", 0.9)
    for m in _PL_DL.finditer(text):
        add(m.start(), m.end(), "DRIVERS_LICENSE", 0.9)
    for m in _DOC_KEYWORD.finditer(text):
        found = _keyword_value(text, m, _DOC_VALUE)
        if found and any("0" <= c <= "9" for c in found[0]) and sum(c.isalnum() for c in found[0]) >= 6:
            add(found[1], found[2], "PASSPORT" if _PASSPORT_KEYWORD.match(m.group(1)) else "GOVERNMENT_ID", 0.9)

    for m in _IE_PPS.finditer(text):
        if v.ie_pps(m.group()) or _has_context(_PPS_CTX, text, m.start(), m.end(), 32):
            add(m.start(), m.end(), "GOVERNMENT_ID")
    for m in _CONTEXT_DIGITS.finditer(text):
        count = len(v.digits(m.group()))
        before = text[max(0, m.start() - 56) : m.start()]
        if 7 <= count <= 12 and _SSN_CTX.search(before) and not _TAX_CTX.search(before):
            add(m.start(), m.end(), "SSN", 0.9)
    for m in _ROUTING.finditer(text):
        if v.aba_routing(m.group()) and _has_context(_ROUTING_CTX, text, m.start(), m.end()):
            add(m.start(), m.end(), "ROUTING_NUMBER")

    for m in _PHONE_INTL.finditer(text):
        if 8 <= len(v.digits(m.group())) <= 15:
            add(m.start(), m.end(), "PHONE", 0.92)
    for m in _PHONE.finditer(text):
        count = len(v.digits(m.group()))
        grouped = any(c in " .-" for c in m.group())
        if _PHONE_CTX.search(text[max(0, m.start() - 56) : m.start()]) and (9 <= count <= 15 or (7 <= count <= 8 and grouped)):
            add(m.start(), m.end(), "PHONE", 0.88)

    return [s for s in _merge(spans) if s.label in enabled]


def _merge(spans: list[Span]) -> list[Span]:
    """Resolve overlaps: the longer span wins, and on a tie the higher score."""
    out: list[Span] = []
    for s in sorted(spans, key=lambda s: (s.start, -(s.end - s.start), s.label)):
        if not out or s.start >= out[-1].end:
            out.append(s)
        else:
            previous = out[-1]
            longer, previous_len = s.end - s.start, previous.end - previous.start
            if longer > previous_len or (longer == previous_len and s.score > previous.score):
                out[-1] = s
    return out
