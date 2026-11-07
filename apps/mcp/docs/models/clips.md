# Clips

Finds the moments in a transcript worth cutting into short videos: ranked best first, never overlapping.

```python
from vulcanus.models.clips.main import Clips

clips = Clips.load()                      # 544 MB (two files)
sentences = [f"Here is the secret about topic {i} that nobody tells you." for i in range(8)]

for clip in clips.clips(sentences, limit=2):
    print(clip.id, round(clip.score, 2), clip.sentence_ids, f"~{clip.estimated_duration_sec:.0f}s")
```

## Returns

A list of `Clip`:

| Field | |
|---|---|
| `id` | 0 for the best |
| `sentence_ids` | which sentences it spans (3 to 10 of them) |
| `text` | those sentences joined |
| `score` | the model's score |
| `percentile` | 1.0 for the best clip, 0.0 for the last |
| `estimated_duration_sec` | from the word count at 2.5 words per second (the transcript has no timestamps) |

## Options

`clips(transcript, *, limit=10)`

- `transcript` is a list of sentences in spoken order. Under three sentences returns `[]`.
- `limit=None` sets the limit from the video's estimated length: 8 clips under 5 minutes, up to 14 beyond 30.
- The limit also sizes the work: candidate spans are built around the `4 * limit` most salient sentences. So a smaller
  limit is faster, and the best set of ten is not the best set of fourteen minus four.

## Good to know

- **It is slow on a CPU:** about 0.1 s per candidate span on 16 cores. A real transcript with the default limit can take
  minutes. The model card reports 3 ms per candidate on Apple's Neural Engine.
- **Quality is unmeasured on this build.** The authors' own metadata says no clip has been read from the LiteRT files
  (the ones used here) to judge quality; only the Core ML build was evaluated.
- Duplicates are removed: a clip sharing more than half its words with a better one is dropped.
- Feed it the output of [Voz](voz.md) split into sentences.
