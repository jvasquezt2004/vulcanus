# Vulcanus MCP

An MCP server that gives a coding agent a toolbox of **small models that run on your machine**: speech to text,
speech cleanup, language and speaker detection, personal-data redaction, photo analysis and more. Long-term memory is provided by
the separate [memory MCP](../memory-mcp/README.md).

Nothing is sent to a cloud service. Model files are downloaded once from Hugging Face and cached.

For installing it into Claude Code, Codex, OpenCode or another client, see the [repository README](../../README.md#install-the-mcp-only).

## What the agent sees

The server starts with **2 tools** visible, so it doesn't flood the agent's context:

| Tool | Purpose |
|---|---|
| `search_tools` | Describe what you want; it returns matching model tools |
| `call_tool` | Run a found tool; required with MCP 2026-07-28 and later |

Behind `search_tools` are 18 model tools:

| Area | Tools |
|---|---|
| Audio and video | `transcribe_audio`, `get_word_timestamps`, `detect_language`, `identify_speakers`, `find_filler_sounds`, `enhance_speech`, `create_video_clips` |
| Text | `detect_text_language`, `detect_toxic_content`, `redact_personal_data`, `restore_personal_data`, `suggest_emoji`, `classify_topics`, `summarize_channel_topics` |
| Images | `analyze_photo`, `find_duplicate_photos`, `suggest_photo_crop`, `check_image_safety` |

Each model, its size and its limits are described in [docs/README.md](docs/README.md).

## Requirements

- [uv](https://docs.astral.sh/uv/) (it also fetches Python 3.13 if you don't have it)
- Disk space for the models you use. They are downloaded **on first use**, from 1 MB up to about 640 MB each.
- Optional: `ffmpeg` and `ffprobe`, needed for M4A, AAC, WebM, MP4 and video input and for `create_video_clips`
  ([audio formats](docs/audio.md))
- Optional on Apple Silicon: the `mlx` extra (`uv sync --extra mlx`) for GPU-accelerated inference

## Apple Silicon (MLX)

On an Apple Silicon Mac the server detects the hardware at startup and enables acceleration in two ways:

- **Converted weights.** Graphs that `onnx2mlx` can convert (Uhm, Clear and Who's speaker-voice graph)
  have their weights saved as MLX safetensors in `~/.cache/vulcanus/mlx/`. The one-time setup runs in the
  background so MCP initialization never waits for it; each model also converts its graph the first time
  it is loaded if needed. The MLX callable is rebuilt on load so tools can use it from any thread.
- **MLX execution provider.** The remaining ONNX graphs (quantized models, Voz) stay as ONNX but run their
  supported subgraphs on the GPU through ONNX Runtime's `MLXExecutionProvider`, with CPU fallback.

Detection uses `sys.platform == "darwin"` and `platform.machine() == "arm64"`. Set `VULCANUS_MLX=0` to
force CPU/ONNX Runtime, or `VULCANUS_MLX=1` to force the MLX path. Without the extra, the provider is
still registered when available; with neither installed everything runs on ONNX Runtime/LiteRT as before.
Converted artifacts are keyed by MLX and `onnx2mlx` versions, so an upgrade rebuilds them automatically.

## Run it

The server speaks MCP over stdio. You normally don't run it by hand; your agent starts it.
It uses the shared `mcp-toolkit` package for tool discovery and routing and can also front
configured downstream MCP servers. The toolkit's standalone `mcp-gateway` provides the same
gateway without Vulcanus model tools.

To try Vulcanus:

```bash
uv run vulcanus          # from this folder, with a project environment
```

### Options

| Option | Default | Meaning |
|---|---|---|
| `--no-embeddings` | off | Search tools with BM25 only. Skips the search-model download (470 MB, multilingual) |
| `--mode dynamic\|proxy\|both` | `both` | How found tools reach older MCP clients. MCP 2026-07-28 and later use `call_tool` in every mode |
| `--top-k N` | 5 | Tools a search returns |
| `--max-loaded N` | 12 | Maximum tools dynamically exposed to older MCP clients |
| `--config FILE` (env `MCP_LAZY_CONFIG`) | none | Front other MCP servers too, in the usual `{"mcpServers": {...}}` format |
| `--connect-timeout SECONDS` | 60 | Maximum time to connect to each downstream server |

Pass options after the command, for example `uv run --project apps/mcp vulcanus --mode proxy`.

## From a shell

The tools also run as commands, for a batch or a script: `uv run vulcanus list`, `uv run vulcanus transcribe_audio --help`,
`uv run vulcanus detect_text_language --json '{"text": "Hola, ¿cómo estás?"}'`. Each command loads its model again and shares
nothing with the next one, so through an agent the MCP server remains the better way: it transcribes a recording once for
every tool that needs the transcript.

## Develop

```bash
uv sync
uv run pytest
```

Library use and each model's API are documented in [docs/](docs/README.md).
