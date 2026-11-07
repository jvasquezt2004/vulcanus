# Toxic

Hate-speech, abuse and threat triage for 23 European languages. For English only, [Toxic (English)](toxic-en.md) is smaller and
slightly better.

```python
from vulcanus.models.toxic.main import Toxic

toxic = Toxic.load()                      # 100 MB
result = toxic.classify("Ich werde dich umbringen", language="de")

print(result.flagged)
for head in result.content:
    print(f"{head.label:8} {head.score:.2f}  flagged={head.flagged}")
print([h.label for h in result.targets if h.flagged])
```

## Returns

A `Toxicity`:

| Field | |
|---|---|
| `flagged` | any content head is over its threshold |
| `content` | three `Head(label, score, flagged)`: `HATEFUL`, `ABUSIVE`, `THREAT` |
| `targets` | ten heads saying who the hate is aimed at (`RACE`, `COLOUR`, `RELIGION`, `DESCENT`, `NATIONAL_ETHNIC_ORIGIN`, `SEXUAL_ORIENTATION`, `GENDER`, `DISABILITY`, `AGE`, `OTHER`); **empty unless `HATEFUL` fired** |
| `language` | the language you passed |

## Options

`classify(text, *, language=None)`. The language is **not detected**; pass it to use that language's thresholds
(only `HATEFUL` has per-language ones), or leave it out for the defaults. Thresholds: `HATEFUL` 0.4, `ABUSIVE` 0.5, `THREAT` 0.5.

Languages: en, de, fr, nl, pt, es, it, pl, da, sv, fi, hu, cs, sk, sl, hr, bg, el, ro, lt, lv, et, ga.

## Good to know

- **It is triage, not a verdict.** Use flags to decide what a person reads first, never to remove content on their own.
  At the default thresholds the model flags roughly 26 to 30% of clean text in several non-English languages (12% in English).
- **`ABUSIVE` is severity, not direction:** it does not say whether anyone is being addressed.
- **Quoting hate can trip it:** counter-speech and news reports repeat the words they argue against.
- The text is cut at 128 tokens.
