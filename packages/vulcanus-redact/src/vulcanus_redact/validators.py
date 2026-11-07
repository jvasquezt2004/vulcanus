"""Checksum validators for structured identifiers.

A pattern alone matches far too much (any 11 digits looks like an ID), so each recognizer in
`deterministic.py` is gated by the identifier's own check digit and, usually, by words nearby.
"""

from __future__ import annotations

import re
from typing import Callable

_ALNUM_UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def digits(s: str) -> list[int]:
    return [int(c) for c in s if "0" <= c <= "9"]


def _wsum(d: list[int], w: list[int]) -> int:
    return sum(a * b for a, b in zip(d, w))


def _day_ok(d: list[int], i: int) -> bool:
    return 1 <= d[i] * 10 + d[i + 1] <= 31


def _month_ok(d: list[int], i: int) -> bool:
    return 1 <= d[i] * 10 + d[i + 1] <= 12


def luhn(d: list[int]) -> bool:
    total, parity = 0, len(d) % 2
    for i, v in enumerate(d):
        if i % 2 == parity:
            v *= 2
            if v > 9:
                v -= 9
        total += v
    return total % 10 == 0


def luhn_card(s: str) -> bool:
    d = digits(s)
    return 13 <= len(d) <= 19 and luhn(d)


def imei(s: str) -> bool:
    d = digits(s)
    return len(d) == 15 and luhn(d)


def se_personnummer(s: str) -> bool:
    d = digits(s)
    if len(d) == 12:
        d = d[2:]
    return len(d) == 10 and luhn(d)


IBAN_LENGTH = {
    "AD": 24, "AE": 23, "AL": 28, "AT": 20, "AZ": 28, "BA": 20, "BE": 16, "BG": 22, "BH": 22, "BR": 29, "BY": 28, "CH": 21,
    "CR": 22, "CY": 28, "CZ": 24, "DE": 22, "DK": 18, "DO": 28, "EE": 20, "EG": 29, "ES": 24, "FI": 18, "FO": 18, "FR": 27,
    "GB": 22, "GE": 22, "GI": 23, "GL": 18, "GR": 27, "GT": 28, "HR": 21, "HU": 28, "IE": 22, "IL": 23, "IS": 26, "IT": 27,
    "JO": 30, "KW": 30, "KZ": 20, "LB": 28, "LC": 32, "LI": 21, "LT": 20, "LU": 20, "LV": 21, "MC": 27, "MD": 24, "ME": 22,
    "MK": 19, "MR": 27, "MT": 31, "MU": 30, "NL": 18, "NO": 15, "PK": 24, "PL": 28, "PS": 29, "PT": 25, "QA": 29, "RO": 24,
    "RS": 22, "SA": 24, "SC": 31, "SE": 24, "SI": 19, "SK": 24, "SM": 27, "TN": 24, "TR": 26, "UA": 29, "VG": 24, "XK": 20,
}  # fmt: skip
_IBAN_SHAPE = re.compile(r"^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$")


def iban_trim(candidate: str) -> str | None:
    """Cut a candidate to the exact length its country's IBANs have (it may have swallowed a word)."""
    want = IBAN_LENGTH.get(candidate[:2].upper())
    if want is None:
        return None
    seen = 0
    for i, ch in enumerate(candidate):
        if ch.isalpha() or ch.isnumeric():
            seen += 1
            if seen == want:
                return candidate[: i + 1]
    return None


def iban(value: str) -> bool:
    """ISO 13616: right length for the country, and the rearranged digits are 1 mod 97."""
    s = value.replace(" ", "").upper()
    if not _IBAN_SHAPE.match(s) or len(s) != IBAN_LENGTH.get(s[:2]):
        return False
    remainder = 0
    for ch in s[4:] + s[:4]:
        n = ord(ch) - 55 if ch.isalpha() else int(ch)
        for digit in str(n):
            remainder = (remainder * 10 + int(digit)) % 97
    return remainder == 1


def aba_routing(v: str) -> bool:
    if len(v) != 9 or not v.isnumeric():
        return False
    d = digits(v)
    return (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8])) % 10 == 0


_SSN = re.compile(r"^(\d{3})[- ](\d{2})[- ](\d{4})$")


def us_ssn(v: str) -> bool:
    m = _SSN.match(v)
    if not m:
        return False
    area, group, serial = m.groups()
    if area in ("000", "666") or 900 <= int(area) <= 999:
        return False
    return group != "00" and serial != "0000"


_BIC = re.compile(r"^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$")


def bic(v: str) -> bool:
    return v == v.upper() and bool(_BIC.match(v)) and v[4:6] not in ("AA", "ZZ")


_DNI = re.compile(r"^(?:\d{8}|[XYZ]\d{7})[A-Z]$")


def es_dni(v: str) -> bool:
    s = v.upper()
    if not _DNI.match(s):
        return False
    number = int({"X": "0", "Y": "1", "Z": "2"}[s[0]] + s[1:8]) if s[0] in "XYZ" else int(s[:8])
    return s[-1] == "TRWAGMYFPDXBNJZSQVHLCKE"[number % 23]


# --- national identification numbers, dispatched by digit count -----------------------------------------------


def pl_pesel(v: str) -> bool:
    d = digits(v)
    if len(d) != 11 or (10 - _wsum(d[:10], [1, 3, 7, 9, 1, 3, 7, 9, 1, 3]) % 10) % 10 != d[10]:
        return False
    return 1 <= (d[2] * 10 + d[3]) % 20 <= 12 and _day_ok(d, 4)


def nl_bsn(v: str) -> bool:
    d = digits(v)
    return len(d) == 9 and any(d) and (_wsum(d[:8], [9, 8, 7, 6, 5, 4, 3, 2]) - d[8]) % 11 == 0


def bg_egn(v: str) -> bool:
    d = digits(v)
    if len(d) != 10:
        return False
    check = _wsum(d[:9], [2, 4, 8, 5, 10, 9, 7, 3, 6]) % 11
    if (0 if check == 10 else check) != d[9]:
        return False
    month = d[2] * 10 + d[3]
    month = month - 20 if 21 <= month <= 32 else month - 40 if 41 <= month <= 52 else month
    return 1 <= month <= 12 and _day_ok(d, 4)


def ro_cnp(v: str) -> bool:
    d = digits(v)
    if len(d) != 13:
        return False
    check = _wsum(d[:12], [2, 7, 9, 1, 4, 6, 3, 5, 8, 2, 7, 9]) % 11
    return (1 if check == 10 else check) == d[12] and 1 <= d[0] <= 9 and _month_ok(d, 3) and _day_ok(d, 5)


def hr_oib(v: str) -> bool:
    d = digits(v)
    if len(d) != 11:
        return False
    r = 10
    for i in range(10):
        r = (r + d[i]) % 10
        if r == 0:
            r = 10
        r = (r * 2) % 11
    return (11 - r) % 10 == d[10]


def ee_isikukood(v: str) -> bool:
    d = digits(v)
    if len(d) != 11:
        return False
    check = _wsum(d[:10], [1, 2, 3, 4, 5, 6, 7, 8, 9, 1]) % 11
    if check == 10:
        check = _wsum(d[:10], [3, 4, 5, 6, 7, 8, 9, 1, 2, 3]) % 11
        if check == 10:
            check = 0
    return check == d[10]


def gr_amka(v: str) -> bool:
    d = digits(v)
    return len(d) == 11 and _month_ok(d, 2) and luhn(d)


def pt_nif(v: str) -> bool:
    d = digits(v)
    if len(d) != 9 or d[0] not in (1, 2, 3, 5, 6, 8, 9):
        return False
    check = 11 - _wsum(d[:8], [9, 8, 7, 6, 5, 4, 3, 2]) % 11
    return (0 if check >= 10 else check) == d[8]


def fr_nir(v: str) -> bool:
    d = digits(v)
    if len(d) != 15 or d[0] not in (1, 2):
        return False
    key = 97 - int("".join(map(str, d[:13]))) % 97
    return d[13] * 10 + d[14] == (97 if key == 0 else key)


def be_rrn(v: str) -> bool:
    d = digits(v)
    if len(d) != 11:
        return False
    base, check = int("".join(map(str, d[:9]))), d[9] * 10 + d[10]
    return (97 - base % 97) % 97 == check or (97 - (2_000_000_000 + base) % 97) % 97 == check


def cz_rc(v: str) -> bool:
    d = digits(v)
    if len(d) != 10:
        return False
    month = d[2] * 10 + d[3]
    if not any(1 <= month - offset <= 12 for offset in (0, 20, 50, 70)):
        return False
    return int("".join(map(str, d))) % 11 == 0


def si_emso(v: str) -> bool:
    d = digits(v)
    if len(d) != 13 or not _month_ok(d, 2):
        return False
    m = _wsum(d[:12], [7, 6, 5, 4, 3, 2, 7, 6, 5, 4, 3, 2]) % 11
    check = 0 if m == 0 else 11 - m
    return check != 10 and check == d[12]


def hu_adoazonosito(v: str) -> bool:
    d = digits(v)
    if len(d) != 10 or d[0] != 8:
        return False
    check = sum(d[i] * (i + 1) for i in range(9)) % 11
    return check != 10 and check == d[9]


def lv_pk(v: str) -> bool:
    d = digits(v)
    if len(d) != 11 or d[0] == 3 or not _month_ok(d, 2):
        return False
    return (1 - _wsum(d[:10], [1, 6, 3, 7, 9, 10, 5, 8, 4, 2])) % 11 % 10 == d[10]


def it_piva(v: str) -> bool:
    d = digits(v)
    if len(d) != 11:
        return False
    odd = sum(d[i] for i in range(0, 10, 2))
    even = sum(x - 9 if x > 9 else x for x in (d[i] * 2 for i in range(1, 10, 2)))
    return (10 - (odd + even) % 10) % 10 == d[10]


def at_svnr(v: str) -> bool:
    d = digits(v)
    if len(d) != 10:
        return False
    weights = [3, 7, 9, 0, 5, 8, 4, 2, 1, 6]
    check = sum(d[i] * weights[i] for i in range(10) if i != 3) % 11
    return check != 10 and check == d[3]


def pl_nip(v: str) -> bool:
    d = digits(v)
    if len(d) != 10:
        return False
    check = _wsum(d[:9], [6, 5, 7, 2, 3, 4, 5, 6, 7]) % 11
    return check != 10 and check == d[9]


_PPS = re.compile(r"^(\d{7})([A-W])([A-W]?)$")
_PPS_LETTERS = "WABCDEFGHIJKLMNOPQRSTUV"


def ie_pps(v: str) -> bool:
    m = _PPS.match(v.upper())
    if not m:
        return False
    total = sum(int(c) * (8 - i) for i, c in enumerate(m.group(1)))
    if m.group(3):
        total += (ord(m.group(3)) - 64) * 9
    return _PPS_LETTERS[total % 23] == m.group(2)


_IT_ODD = {
    **dict(zip("0123456789", [1, 0, 5, 7, 9, 13, 15, 17, 19, 21])),
    **dict(zip("ABCDEFGHIJKLMNOPQRSTUVWXYZ", [1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 11, 3, 6, 8, 12, 14, 16, 10, 22, 25, 24, 23])),
}
_IT_CF = re.compile(r"^[A-Z0-9]{16}$")


def it_codice_fiscale(v: str) -> bool:
    s = v.upper()
    if not _IT_CF.match(s):
        return False
    total = 0
    for i in range(15):
        total += _IT_ODD[s[i]] if i % 2 == 0 else (int(s[i]) if s[i].isnumeric() else ord(s[i]) - 65)
    return chr(65 + total % 26) == s[15]


_HETU = re.compile(r"^(\d{6})[-+A-F](\d{3})([0-9A-Y])$")


def fi_hetu(v: str) -> bool:
    m = _HETU.match(v.replace(" ", "").upper())
    return bool(m) and "0123456789ABCDEFHJKLMNPRSTUVWXY"[int(m.group(1) + m.group(2)) % 31] == m.group(3)


# national ID validators to try, keyed by how many digits the candidate has
NATIONAL_ID: dict[int, list[Callable[[str], bool]]] = {
    9: [nl_bsn, pt_nif],
    10: [bg_egn, cz_rc, hu_adoazonosito, pl_nip, at_svnr],
    11: [pl_pesel, hr_oib, gr_amka, ee_isikukood, lv_pk, be_rrn, it_piva],
    13: [ro_cnp, si_emso],
    15: [fr_nir],
}


# --- VAT numbers, one checksum per country (the number without its country prefix) ---------------------------


def _full(pattern: str) -> Callable[[str], bool]:
    compiled = re.compile(f"^{pattern}$")
    return lambda n: bool(compiled.match(n))


def _vat_at(n: str) -> bool:
    if not re.fullmatch(r"U\d{8}", n):
        return False
    d, s = digits(n), 4
    for i in range(7):
        x = d[i] * (2 if i % 2 == 1 else 1)
        s += x - 9 if x > 9 else x
    return (10 - s % 10) % 10 == d[7]


def _vat_bg(n: str) -> bool:
    if re.fullmatch(r"\d{9}", n):
        d = digits(n)
        s = sum(d[i] * (i + 1) for i in range(8)) % 11
        if s == 10:
            s = sum(d[i] * (i + 3) for i in range(8)) % 11
            if s == 10:
                s = 0
        return s == d[8]
    return bool(re.fullmatch(r"\d{10}", n)) and bg_egn(n)


def _vat_cy(n: str) -> bool:
    if not re.fullmatch(r"\d{8}[A-Z]", n):
        return False
    translate, d = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21], digits(n)
    s = sum(translate[d[i]] if i % 2 == 0 else d[i] for i in range(8))
    return chr(65 + s % 26) == n[8]


def _vat_cz(n: str) -> bool:
    if re.fullmatch(r"\d{8}", n):
        d = digits(n)
        s = sum(d[i] * (8 - i) for i in range(7)) % 11
        return (11 - s) % 10 == d[7]
    return bool(re.fullmatch(r"\d{10}", n)) and cz_rc(n)


def _vat_de(n: str) -> bool:
    if not re.fullmatch(r"\d{9}", n):
        return False
    d, p = digits(n), 10
    for i in range(8):
        s = (d[i] + p) % 10
        if s == 0:
            s = 10
        p = (s * 2) % 11
    return (11 - p) % 10 == d[8]


def _vat_el(n: str) -> bool:
    if not re.fullmatch(r"\d{9}", n):
        return False
    d = digits(n)
    s = sum(d[i] * (1 << (8 - i)) for i in range(8)) % 11
    return (s if s < 10 else 0) == d[8]


def _vat_fi(n: str) -> bool:
    if not re.fullmatch(r"\d{8}", n):
        return False
    d = digits(n)
    s = _wsum(d[:7], [7, 9, 10, 5, 8, 4, 2]) % 11
    return s != 1 and (0 if s == 0 else 11 - s) == d[7]


def _vat_fr(n: str) -> bool:
    if not re.fullmatch(r"\d{11}", n):
        return False
    siren = n[2:]
    d, total = digits(siren), 0
    for i in range(len(d)):
        x = d[len(d) - 1 - i] * (2 if i % 2 == 1 else 1)
        total += x - 9 if x > 9 else x
    return total % 10 == 0 and int(n[:2]) == (12 + 3 * (int(siren) % 97)) % 97


def _vat_ie(n: str) -> bool:
    m = _PPS.match(n)
    if not m:
        return False
    total = sum(int(c) * (8 - i) for i, c in enumerate(m.group(1)))
    if m.group(3):
        total += (ord(m.group(3)) - 64) * 9
    return _PPS_LETTERS[total % 23] == m.group(2)


def _vat_lt(n: str) -> bool:
    if not re.fullmatch(r"\d{9}|\d{12}", n):
        return False
    d = digits(n)
    k = len(d)
    s = sum(d[i] * ((i % 9) + 1) for i in range(k - 1)) % 11
    if s == 10:
        s = sum(d[i] * ((i % 9) + 3) for i in range(k - 1)) % 11
        if s == 10:
            s = 0
    return s == d[k - 1]


def _vat_ro(n: str) -> bool:
    if not re.fullmatch(r"\d{2,10}", n):
        return False
    body = n[:-1]
    weights = [7, 5, 3, 2, 1, 7, 5, 3, 2][-len(body):]
    s = sum(int(c) * w for c, w in zip(body, weights)) * 10 % 11
    return (0 if s == 10 else s) == int(n[-1])


def _vat_se(n: str) -> bool:
    if not re.fullmatch(r"\d{10}01", n):
        return False
    d, total = digits(n)[:10], 0
    for i in range(10):
        x = d[i] * (2 if i % 2 == 0 else 1)
        total += x - 9 if x > 9 else x
    return total % 10 == 0


def _vat_si(n: str) -> bool:
    if not re.fullmatch(r"\d{8}", n):
        return False
    d = digits(n)
    check = 11 - _wsum(d[:7], [8, 7, 6, 5, 4, 3, 2]) % 11
    return check != 10 and (0 if check == 11 else check) == d[7]


VAT: dict[str, Callable[[str], bool]] = {
    "AT": _vat_at,
    "BE": lambda n: bool(re.fullmatch(r"0\d{9}", n)) and 97 - int(n[:8]) % 97 == int(n[-2:]),
    "BG": _vat_bg,
    "CY": _vat_cy,
    "CZ": _vat_cz,
    "DE": _vat_de,
    "DK": lambda n: bool(re.fullmatch(r"\d{8}", n)) and _wsum(digits(n), [2, 7, 6, 5, 4, 3, 2, 1]) % 11 == 0,
    "EE": lambda n: bool(re.fullmatch(r"\d{9}", n)) and (10 - _wsum(digits(n)[:8], [3, 7, 1, 3, 7, 1, 3, 7]) % 10) % 10 == digits(n)[8],
    "EL": _vat_el,
    "ES": _full(r"[A-Z0-9]\d{7}[A-Z0-9]"),
    "FI": _vat_fi,
    "FR": _vat_fr,
    "HR": hr_oib,
    "HU": lambda n: bool(re.fullmatch(r"\d{8}", n)) and (10 - _wsum(digits(n)[:7], [9, 7, 3, 1, 9, 7, 3]) % 10) % 10 == digits(n)[7],
    "IE": _vat_ie,
    "IT": it_piva,
    "LT": _vat_lt,
    "LU": lambda n: bool(re.fullmatch(r"\d{8}", n)) and int(n[:6]) % 89 == int(n[-2:]),
    "LV": _full(r"\d{11}"),
    "MT": lambda n: bool(re.fullmatch(r"\d{8}", n)) and (37 - _wsum(digits(n)[:6], [3, 4, 6, 7, 8, 9]) % 37) % 37 == int(n[-2:]),
    "NL": _full(r"\d{9}B\d{2}"),
    "PL": pl_nip,
    "PT": pt_nif,
    "RO": _vat_ro,
    "SE": _vat_se,
    "SI": _vat_si,
    "SK": lambda n: bool(re.fullmatch(r"\d{10}", n)) and int(n) % 11 == 0,
}
VAT["GR"] = VAT["EL"]
# for these countries a VAT number has no checksum, so only the shape is checked and a nearby word is required
VAT_SHAPE_ONLY = {"ES", "LV", "NL"}
