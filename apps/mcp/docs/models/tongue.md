# Tongue

Names the language of a text, even a short one. 59 languages.

```python
from vulcanus.models.tongue.main import Tongue

tongue = Tongue.load()                    # 2 MB, runs in microseconds
result = tongue.detect("kann ich das haben")

print(result.language, result.reliability, result.too_close_to_call)
print([(c.language, round(c.probability, 3)) for c in result.candidates])
```

## Returns

A `Detection`:

| Field | |
|---|---|
| `language` | the best guess, or `None` for text with nothing to read |
| `candidates` | `top_k` guesses as `Prediction(language, probability)`, best first |
| `reliability` | `"confident"`, `"likely"`, `"tentative"` or `"empty"` |
| `too_close_to_call` | the top two are within 0.12 of each other ("la casa" is as much Italian as Spanish) |
| `normalized` | the cleaned text the model read |
| `route` | what the script alone said: `verdict` (`decisive`, `narrowing`, `ambiguous`), `candidates`, `script` |

## Options

`detect(text, *, top_k=3)`

## Good to know

- **Trust `reliability`, not the probability.** Probabilities are far too confident on short text: "hi i am" comes out as
  Welsh. Reliability is judged from the text's length and the lead over the runner-up.
- **Script first.** If one language owns the script (Thai, Greek, Korean...) the answer is immediate and `confident`. Cyrillic,
  Arabic, Devanagari and Bengali narrow the choice to a few languages and the model picks among them.
- **Cleaning:** URLs, emails, @mentions, #hashtags, digits and emoji are removed first; accents are kept on purpose.
- Matches the reference's 19 detection cases (probabilities to within 1e-5).
