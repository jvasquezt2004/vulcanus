# Audio input

Every model that listens (Voz, Ear, Who, Align, Uhm) takes the same kind of input and prepares it the same way
(`vulcanus.core.audio.load_audio`).

## A file path

```python
from vulcanus.models.voz.main import Voz

transcript = Voz.load().transcribe("talk.wav")
```

| Format | Works |
|---|---|
| WAV (any bit depth, sample rate or channel count), FLAC, OGG, Opus, MP3 | directly |
| M4A, AAC, WebM, MP4 and other video containers (the audio track is used) | through `ffmpeg`, if it is installed |

If a file is not one of the direct formats and `ffmpeg` is missing, you get a `ValueError` that says so. A path that
does not exist raises `FileNotFoundError`. A file that is not audio raises a `ValueError` naming the file.

Stereo is averaged to mono and everything is resampled to what the model needs (16 kHz for all of these), so you never
convert files yourself.

## An array of samples

```python
import numpy as np

samples = np.zeros(48_000, dtype=np.float32)      # one second of silence at 48 kHz
transcript = Voz.load().transcribe(samples, sample_rate=48_000)
```

Arrays are floats in -1..1, shaped `(n,)` or `(n, channels)`, and **need** `sample_rate=`.

## Long recordings

Voz cuts audio into pieces of at most 30 seconds, at quiet moments so words are not sliced, and shifts the times back.
Who works on pieces of up to 5 minutes and joins them by voice. Ear listens to three 30-second windows chosen for
sounding like speech. None of them need the whole recording in a model call, though the decoded samples are held in memory
(an hour is about 230 MB).
