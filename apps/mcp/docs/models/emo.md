# Emo

Suggests emoji for a short task, calendar entry or message. 23 languages.

```python
from vulcanus.models.emo.main import Emo

emo = Emo.load()                          # 11 MB
for suggestion in emo.suggest("birthday party tomorrow", limit=3):
    print(suggestion.emoji, round(suggestion.confidence, 2))

print(emo.suggest("go for a run", limit=1, skin_tone="medium")[0].emoji)    # a medium-skin runner
```

## Returns

A list of `Suggestion(emoji, confidence)`, best first. Blank text returns `[]`.

## Options

`suggest(text, *, limit=3, skin_tone=None)`. `skin_tone` is one of `light`, `medium_light`, `medium`, `medium_dark`, `dark`, and
applies to the emoji that can carry one (people, hands); others are unchanged.

## Good to know

- It picks from 812 emoji and works on any script, including Japanese, Thai and Hindi.
- Confidences are shares of one distribution, so they add up across all emoji, not across the few you ask for.
- Checked against the reference's expectations (for example "Pay my bills" gives a money or card emoji), not against exact scores.
