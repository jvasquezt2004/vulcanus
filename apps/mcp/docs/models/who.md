# Who

Speaker diarization: who spoke when, as one list of turns.

```python
from vulcanus.models.who.main import Who

who = Who.load()                          # 99 MB
result = who.diarize("meeting.wav")

print(result.speaker_count, "speakers in", round(result.duration, 1), "s")
for turn in result.turns[:5]:
    print(f"speaker {turn.speaker}: {turn.start:6.1f}s - {turn.end:6.1f}s")
```

## Returns

A `Diarization`:

| Field / method | |
|---|---|
| `turns` | list of `Turn(speaker, start, end, duration)`, sorted by start; speakers are numbered 0, 1, 2... in order of first appearance |
| `speaker_count`, `duration` | |
| `turns_of(speaker)` | one speaker's turns |
| `speakers(minimum_share=0.0)` | the speakers who spoke at least that share of the recording |
| `keeping_speakers(minimum_share)` | a copy without the quiet speakers, renumbered |

Turns of different speakers can overlap: both are speaking.

## Options

`diarize(audio, *, sample_rate=None)`

## Good to know

- **Long recordings** are cut into 5-minute pieces, each diarized alone, and the pieces are joined by voice: every speaker
  found in a piece gets a voice print, and similar prints are the same person. An hour of audio takes about a minute and a half.
- **A single short voice may return no speakers.** The model is built for conversations. The official SDK does the same on
  an 11-second clip of one person reading.
- **Speakers can be split.** On one test file the same person came out as two speakers (the official SDK did too). Treat
  the count as an estimate, and use `keeping_speakers(0.05)` to drop speakers who barely spoke.
- It does not know who anyone is, and it does not transcribe. Pair it with [Voz](voz.md) by matching each word's time to a turn.
