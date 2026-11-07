# Redact

Finds personal data in text and replaces it with placeholders, in 27 languages. The result can go to an LLM, and the reply
can be put back together with the real values.

```python
from vulcanus.models.redact.main import Redact

redact = Redact.load()                    # 24 MB
result = redact.redact("Call Anna Kovács at anna@example.hu, IBAN GB29NWBK60161331926819")

print(result.redacted_text)
# Call [GIVEN_NAME_1] [SURNAME_1] at [EMAIL_1], IBAN [BANK_ACCOUNT_1]

reply = "Please email [EMAIL_1] and greet [GIVEN_NAME_1]."      # for example, what an LLM answered
print(result.restore(reply))
```

## Returns

A `Redaction`:

| Field / method | |
|---|---|
| `redacted_text` | the text with each item replaced by `[LABEL_n]`, numbered per label in reading order |
| `items` | list of `Item(label, original, placeholder, confidence, start, end)`; `start` and `end` are character offsets in the original |
| `restore(text)` | replaces the placeholders in `text` with the original values |

## Options

`redact(text, *, min_confidence=0.6, labels=None)`

- `min_confidence` (0 to 1) drops detections the model is less sure of.
- `labels` limits what is redacted: a set such as `{"EMAIL", "PHONE"}`. The default is everything except `ORG`.

Labels: `GIVEN_NAME`, `SURNAME`, `STREET_NAME`, `BUILDING_NUMBER`, `SECONDARY_ADDRESS`, `CITY`, `STATE`, `ZIP_CODE`, `EMAIL`,
`PHONE`, `CREDIT_CARD`, `BANK_ACCOUNT`, `ROUTING_NUMBER`, `IP_ADDRESS`, `URL`, `GOVERNMENT_ID`, `PASSPORT`, `DRIVERS_LICENSE`,
`TAX_ID`, `SSN`, `IMEI`, and `ORG` (detected, but off by default).

## Good to know

- **Two layers.** Things with a format (emails, IBANs, cards, national IDs, tax numbers, passports...) are found by patterns
  gated by checksums and nearby words ("passport", "IBAN"), so a random 9-digit number is not flagged. Names and addresses have
  no format, so a token classifier finds them. The pattern layer matches the reference on all 1,362 of its test cases.
- **It is not perfect.** The model can mislabel a word ("the Henderson account" tags *Henderson* as a city) and can miss
  names in unusual text. Review before relying on it for compliance.
- Long text is processed in overlapping chunks of about 150 characters, so names on a boundary are still seen whole.
