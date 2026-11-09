# Clear

Cleans up speech: removes background noise and room echo, then brings the loudness to a delivery target. Messy recording
in, clean 48 kHz audio out.

```python
from vulcanus.models.clear.main import Clear

clear = Clear.load()                      # 24 MB
result = clear.enhance("talk.wav")

print(f"{result.duration:.1f}s at {result.sample_rate} Hz")
print(f"loudness {result.input_lufs:.1f} -> {result.output_lufs:.1f} LUFS, peak {result.true_peak_dbfs:.1f} dBFS")
```

Save the audio with `save`; the format follows the extension (WAV and FLAC are written as 16-bit):

```py
result.save("talk_clean.wav")
```

## Returns

An `Enhancement`:

| Field | |
|---|---|
| `samples` | the cleaned audio, mono `float32` (not included in `model_dump()`) |
| `sample_rate` | always 48,000 |
| `duration` | seconds |
| `variant` | `"studio"` or `"natural"` |
| `input_lufs` | loudness of the cleaned audio before the gain was applied; `None` if loudness was off, or there was nothing to measure |
| `output_lufs` | loudness of `samples`; `None` for silence or under 0.4 s of sound |
| `true_peak_dbfs` | the highest level, estimated between samples as well; `None` for silence |

## Options

`Clear.load(variant="studio")` picks the weights; `enhance(audio, *, sample_rate=None, strength=1.0, loudness=-19.0, max_gain_db=9.0, ceiling_dbtp=-1.5, progress=None)`
does the work.

| `variant` | Character | Use it for |
|---|---|---|
| `"studio"` | quiet and clean; silences sit close to zero | solo podcasts, tutorials, voiceover, screen recordings |
| `"natural"` | keeps room tone, breaths and lip texture | interviews, treated rooms, remote guests, where total silence would sound wrong |

Each variant is its own 24 MB download.

| Option | |
|---|---|
| `strength` | 0 to 1. How much of the cleanup to keep: the result is blended with the original, so `0.7` is a lighter touch |
| `loudness` | integrated loudness to reach, in LUFS: `PODCAST_LUFS` (-19, Apple Podcasts, the default), `STREAMING_LUFS` (-14, Spotify and YouTube), `BROADCAST_LUFS` (-23, EBU R128). `None` leaves the level as the model made it |
| `max_gain_db` | the most the level may be raised, 9 by default |
| `ceiling_dbtp` | nothing may rise above this, -1.5 by default; a limiter holds it |
| `progress` | `progress(done, total)`, called after each 2 s window |

```python
from vulcanus.models.clear.main import STREAMING_LUFS

lighter = clear.enhance("talk.wav", strength=0.7, loudness=STREAMING_LUFS)
print(f"{lighter.output_lufs:.1f} LUFS")  # a quiet recording ends below -14: see the gain cap below
```

## Good to know

- **How it works:** the audio is made mono at 48 kHz and cut into frames of 20 ms. Each frame's spectrum and two running-mean
  normalized features go through the model in windows of 2 s; the inverse transform puts the audio back together. Then the
  loudness is measured (ITU-R BS.1770-4: K-weighted, gated), a gain moves it to the target, and a 5 ms look-ahead limiter
  holds the ceiling. The model is DeepFilterNet 3 fine-tuned by Desert Ant Labs.
- **The gain cap:** a very quiet recording ends *below* the target. Lifting it all the way would also lift whatever noise
  the model left, so the gain is limited to `max_gain_db`. The result's `output_lufs` always says where it landed.
- **Speech only.** Music and sound effects count as noise and are pulled down. Overlapping speakers stay overlapping, and
  voices are not changed, cloned or transcribed (see [Voz](voz.md) for that).
- **Mono out.** A stereo recording is averaged to one channel first.
- **Checked against the SDK.** On the reference signal in the Desert Ant Labs test suite this port lands 0.44 dB from its
  published loudness and 0.56 dB from its published peak, which is the same distance the SDK's own Linux build has from the
  Apple reference it was recorded on.
- **Time and memory.** About 40x faster than real time on the development machine's CPU (10 minutes in 15 s), once the model
  has loaded. The whole file is held in memory: allow about 3 GB per hour of audio, and cut longer recordings first.
- **Not checked by ear.** The tests measure noise removal and loudness, but no one listened to the output.
- **License.** The weights use the [Desert Ant Labs Source-Available License](https://license.desertant.com/) (free below
  100,000 monthly licenses per platform, with credit to Desert Ant Labs where users see it) and build on DeepFilterNet 3
  (MIT, Hendrik Schröter).
