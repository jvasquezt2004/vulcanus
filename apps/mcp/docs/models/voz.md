# Voz

Speech to text, with the start and end of every word. 25 European languages.

```python
from vulcanus.models.voz.main import Voz

voz = Voz.load()                          # 640 MB the first time, then cached
transcript = voz.transcribe("talk.wav")   # any audio file: see ../audio.md

print(transcript.text)
for word in transcript.words[:4]:
    print(f"{word.start:5.2f}-{word.end:5.2f}  {word.text}")
```

## Returns

A `Transcript`:

| Field | |
|---|---|
| `text` | the whole transcript, with punctuation and capitals |
| `words` | list of `Word(text, start, end)`; times in seconds, from the start of the recording |
| `duration` | length of the audio in seconds |
| `realtime_factor` | seconds of audio transcribed per second of computing |

## Options

`transcribe(audio, *, sample_rate=None, max_chunk_seconds=30.0)`

- `sample_rate` is required when `audio` is an array of samples.
- `Voz.load(precision="fp32")` loads the full-precision weights (2.4 GB) instead of the default int8.

## Good to know

- **Speed:** about 6 to 18 times faster than real time on a CPU.
- **Word times** come in steps of 80 ms. A short word can span a single step; [Align](align.md) refines them.
- **Languages:** Bulgarian, Croatian, Czech, Danish, Dutch, English, Estonian, Finnish, French, German, Greek, Hungarian,
  Italian, Latvian, Lithuanian, Maltese, Polish, Portuguese, Romanian, Russian, Slovak, Slovenian, Spanish, Swedish, Ukrainian.
  The language is not detected: audio in another language comes back as plausible wrong text. Use [Ear](ear.md) first if unsure.
- **Accuracy:** the int8 weights make occasional word errors (on the test clip, "before" came out as "for"). The reference
  Parakeet runner makes the same one, so this is the model, not the port.
- **What it is:** NVIDIA's Parakeet TDT 0.6B v3 through its standard ONNX export, which is what Desert Ant's Voz is built on.
  Desert Ant's own graphs are not used.
- **Long audio** is cut at quiet points and each piece is transcribed on its own, so the words next to a cut can be slightly worse.
