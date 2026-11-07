# Toxic (English)

The same model as [Toxic](toxic.md), trained on English only, from a smaller encoder (a fifth of the parameters). On
English it scores slightly higher than the multilingual one, like Whisper's `.en` models.

```python
from vulcanus.models.toxic_en.main import ToxicEn

toxic = ToxicEn.load()                    # 33 MB
result = toxic.classify("I will kill you tomorrow", language="en")

print(result.flagged, [h.label for h in result.content if h.flagged])
```

It returns the same `Toxicity` result and takes the same options as `Toxic`: see [toxic.md](toxic.md). Only English
(`language="en"`) has its own thresholds. For any other language use `Toxic`.
