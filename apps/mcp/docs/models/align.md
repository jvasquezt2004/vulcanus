# Align

Moves word times onto the real boundaries in the audio. Give it words with rough times (from a transcriber) and the audio.

```python
from vulcanus.models.align.main import Align, WordTiming
from vulcanus.models.voz.main import Voz

voz = Voz.load()
align = Align.load()                      # 1 MB

transcript = voz.transcribe("talk.wav")
rough = [WordTiming(text=w.text, start=w.start, end=w.end) for w in transcript.words]
refined = align.refine(rough, "talk.wav", language="en")

for before, after in list(zip(rough, refined))[:4]:
    print(f"{before.text:10} {before.start:5.2f}-{before.end:5.2f}  ->  {after.start:5.2f}-{after.end:5.2f}  refined={after.refined}")
```

## Returns

A list of `WordTiming(text, start, end, refined)`, in the same order as the input. `refined` is true when the times were moved.

## Options

`refine(words, audio, *, language, sample_rate=None)`

- `language` is an ISO code; only the first two letters count (`"en-US"` works). Supported: German, English, Spanish,
  French, Italian, Japanese, Korean, Portuguese, Chinese. `align.is_supported("xx")` tells you. Words in another language
  come back unchanged.
- Times must be finite and between -1 and 10,000,000 seconds; otherwise a `ValueError` names the word.

## Good to know

- **How it works:** every word contributes two boundaries (its start and its end). A coarse stage finds each within about
  1.2 s of the rough time, a fine stage looks again within 0.4 s, and a small tree model decides the final shift from how
  confident both stages were.
- **It leaves a boundary alone** when the stages disagree, when the boundary lies far past the end of the audio, or when
  the corrected start would land after the corrected end; those words come back with `refined=False`.
- **It does not know what is correct:** it moves times toward what the audio shows. Without ground-truth times you can
  only judge the shifts by listening.
