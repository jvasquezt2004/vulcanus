# Ear

Names the language being spoken in a recording. 103 languages.

```python
from vulcanus.models.ear.main import Ear

ear = Ear.load()                          # 11 MB
detection = ear.identify("talk.wav")

print(detection.language, round(detection.confidence, 2), detection.reliable)
print([(c.language, round(c.probability, 2)) for c in detection.candidates[:3]])
```

## Returns

A `Detection`:

| Field | |
|---|---|
| `language` | the most likely language code (`"en"`, `"pt"`...) |
| `confidence` | its probability, 0 to 1 |
| `reliable` | whether the answer is worth acting on (see below) |
| `candidates` | the top five as `Candidate(language, probability)`, best first |
| `windows` | how many 30-second windows were listened to |

## Options

`identify(audio, *, sample_rate=None, windows=3)`

## Good to know

- **How it works:** it picks the `windows` (default 3) most speech-like 30-second stretches of the recording, because
  the start of a file is often music or titles, and averages their probabilities.
- **`reliable`** is false when the top two candidates are within 0.25 of each other, and always false for Norwegian,
  Swedish and Danish, which the model confuses with each other confidently. The language is still reported.
- **Use it before** [Voz](voz.md) when you don't know the language: Voz does not detect it.
