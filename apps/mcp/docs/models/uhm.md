# Uhm

Finds filler sounds ("uh", "um", "hmm") in a recording and says when they happen, without a transcript.

```python
from vulcanus.models.uhm.main import Uhm

uhm = Uhm.load()                          # 45 MB
result = uhm.detect("talk.wav", bias="balanced")

print(f"{len(result.fillers)} fillers in {result.duration:.1f}s")
for filler in result.fillers:
    print(f"{filler.start:6.2f}s - {filler.end:6.2f}s  confidence {filler.confidence:.2f}")
```

## Returns

A `Detection`: `fillers` (list of `Filler(start, end, confidence)`, in seconds) and `duration`.

## Options

`detect(audio, *, sample_rate=None, bias="balanced")`

| `bias` | A frame counts as a filler at | Use it |
|---|---|---|
| `"recall"` | 0.50 | when you will review each one and would rather not miss any |
| `"balanced"` | 0.65 | by default |
| `"precision"` | 0.75 | when you cut fillers automatically |

## Good to know

- **How it works:** the audio goes through the model in 30-second windows (a new one every 25 s). The model scores every
  20 ms; scores in overlaps are averaged; frames over the threshold form runs; runs within 0.1 s of each other merge, and
  runs under 0.12 s are dropped.
- **No filler types.** The model also separates uh, um, hmm, "and" and other, but the SDK that names them uses an Apple
  framework, so here you only get where a filler is, not which one.
- **Trained on English;** other languages work by acoustic transfer and are not measured.
- **Not checked on a real filler:** the tests cover the logic and show clean reading produces no fillers, but there was no
  recording with an "um" to check detection against.
