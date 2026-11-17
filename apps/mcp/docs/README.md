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
| [Clear](models/clear.md) | clean up speech: noise, echo and loudness | `enhance(audio)` | 24 MB |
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

Model tools inherit `mcp_toolkit.Tool` and are searchable before being exposed to the client.
The shared toolkit provides the always-visible `search_tools` and `call_tool` gateway tools;
`call_tool` is available in every mode. Tools can use `mcp_toolkit.report_progress` to report
progress to the client.

## Loading

`Model.load()` (also `Model.from_pretrained()`) takes the same options everywhere:

| Option | |
|---|---|
| `local_files_only=True` | never touch the network; use what is cached |
| `revision="..."` | pin a Hugging Face revision instead of `main` |
| `cache_dir=...` | where to keep the downloaded files |
| `num_threads=...` | CPU threads (LiteRT models default to all cores) |

Loading takes from a fraction of a second to a few seconds, so load once and reuse the instance.

## Apple Silicon acceleration

`Model.graph()` is the single entry point for every ONNX graph. On an Apple Silicon Mac it picks, in order:

1. Cached MLX weights (`.safetensors`, created with `onnx2mlx`) in `~/.cache/vulcanus/mlx/`. Uhm, Clear
   and Who's speaker-voice graph convert cleanly and their outputs match ONNX Runtime within the
   precision of the source weights. The callable is rebuilt on load because a serialized `.mlxfn`
   bakes GPU stream ids that are only valid in the thread that created it.
2. The MLX execution provider (`onnxruntime-ep-mlx`) for graphs whose operators `onnx2mlx` cannot handle
   (`MatMulNBits`, `DequantizeLinear`, `STFT`, `LSTM`), falling back to CPU per subgraph.
3. Plain ONNX Runtime CPU elsewhere.

The first-start pass is in `vulcanus_redact.mlx.prepare_mlx_startup()` (started from `vulcanus.mcp.main`);
`VULCANUS_MLX=0` disables it. The `mlx` optional extra supplies `mlx`, `onnx`, `onnx2mlx` and
`onnxruntime-ep-mlx` on macOS/arm64; GPU acceleration still uses the provider if only that package is installed.

## Where the weights and code come from

Most models are Desert Ant Labs' (source-available license: free below 100,000 monthly active devices per platform,
with attribution; see <https://license.desertant.com/>). These Python pipelines are ports of their SDK logic, checked against
the fixtures in its test suite and, for Who and Eye, against the official JavaScript SDK on the same inputs. Voz is the
exception: it runs NVIDIA's Parakeet TDT 0.6B v3 (CC BY 4.0), which is what Desert Ant's Voz is built on.
Clear is DeepFilterNet 3 (MIT) fine-tuned by Desert Ant Labs; its port also carries the SDK's loudness mastering.
