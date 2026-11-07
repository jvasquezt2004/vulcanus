# Models

Every model is used the same way: load it once, then call its one main method.

```python
from vulcanus.models.tongue.main import Tongue

tongue = Tongue.load()                    # downloads on first use, cached afterwards
result = tongue.detect("kann ich das haben")
print(result.language)                    # "de"
```

Results are [pydantic](https://docs.pydantic.dev) models: use the fields directly, or `result.model_dump()` /
`result.model_dump_json()` to get plain data (what a tool should return).

| Model | What it does | Main call | Download |
|---|---|---|---:|
| [Voz](models/voz.md) | speech to text with word times | `transcribe(audio)` | 640 MB |
| [Ear](models/ear.md) | which language is being spoken | `identify(audio)` | 11 MB |
| [Who](models/who.md) | who spoke when | `diarize(audio)` | 99 MB |
| [Align](models/align.md) | move word times onto the real audio | `refine(words, audio, language=)` | 1 MB |
| [Uhm](models/uhm.md) | find "uh", "um", "hmm" | `detect(audio)` | 45 MB |
| [Tongue](models/tongue.md) | which language is this text | `detect(text)` | 2 MB |
| [Toxic](models/toxic.md) | hate and abuse triage, 23 languages | `classify(text)` | 100 MB |
| [Toxic (English)](models/toxic-en.md) | the same, English only | `classify(text)` | 33 MB |
| [Redact](models/redact.md) | remove personal data from text | `redact(text)` | 24 MB |
| [Emo](models/emo.md) | suggest emoji for a phrase | `suggest(text)` | 11 MB |
| [Gist](models/gist.md) | tag a text with 36 topics | `classify(text)` | 81 MB |
| [Clips](models/clips.md) | find moments worth cutting from a transcript | `clips(sentences)` | 544 MB |
| [Eye](models/eye.md) | tag, score and crop photos | `analyze(image)` | 64 MB |
| [Moderator](models/moderator.md) | NSFW image score | `analyze(image)` | 9 MB |

Audio inputs accept most formats: see [audio.md](audio.md).

## MCP tools

Model tools inherit `vulcanus.mcp.local.Tool` and are searchable before being exposed to the client.
Gateway tools inherit `vulcanus.mcp.global_tool.GlobalTool[Args]` and are always visible, including in
dynamic mode and regardless of the loaded-tool limit. Register instances in `Gateway.global_tools`;
their constructor receives the gateway, `args_model` is derived from the Pydantic argument type, and
their async `run(state, args)` returns an MCP `CallToolResult`. The parent validates arguments before
calling `run`. `search_tools` and `call_tool` use this interface; `call_tool` is available in every mode.

## Loading

`Model.load()` (also `Model.from_pretrained()`) takes the same options everywhere:

| Option | |
|---|---|
| `local_files_only=True` | never touch the network; use what is cached |
| `revision="..."` | pin a Hugging Face revision instead of `main` |
| `cache_dir=...` | where to keep the downloaded files |
| `num_threads=...` | CPU threads (LiteRT models default to all cores) |

Loading takes from a fraction of a second to a few seconds, so load once and reuse the instance.

## Where the weights and code come from

Most models are Desert Ant Labs' (source-available license: free below 100,000 monthly active devices per platform,
with attribution; see <https://license.desertant.com/>). These Python pipelines are ports of their SDK logic, checked against
the fixtures in its test suite and, for Who and Eye, against the official JavaScript SDK on the same inputs. Voz is the
exception: it runs NVIDIA's Parakeet TDT 0.6B v3 (CC BY 4.0), which is what Desert Ant's Voz is built on.
