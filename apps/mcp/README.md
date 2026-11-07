# Vulcanus MCP

An MCP server that gives a coding agent a toolbox of **small models that run on your machine**: speech to text,
language and speaker detection, personal-data redaction, photo analysis and more. It also gives the agent a
**long-term memory** that persists across projects and sessions.

Nothing is sent to a cloud service. Model files are downloaded once from Hugging Face and cached.

For installing it into Claude Code, Codex, OpenCode or another client, see the [repository README](../../README.md#install-the-mcp-only).

## What the agent sees

The server starts with **9 tools** visible, so it doesn't flood the agent's context:

| Tool | Purpose |
|---|---|
| `search_tools` | Describe what you want; it returns the matching model tools and loads them |
| `call_tool` | Run a found tool (for clients that don't pick up newly added tools) |
| `memory_remember` `memory_recall` `memory_update` `memory_forget` `memory_consolidate` `memory_explore` `memory_entity` | Long-term memory ([details](docs/memory.md)) |

Behind `search_tools` are 17 model tools:

| Area | Tools |
|---|---|
| Audio and video | `transcribe_audio`, `get_word_timestamps`, `detect_language`, `identify_speakers`, `find_filler_sounds`, `create_video_clips` |
| Text | `detect_text_language`, `detect_toxic_content`, `redact_personal_data`, `restore_personal_data`, `suggest_emoji`, `classify_topics`, `summarize_channel_topics` |
| Images | `analyze_photo`, `find_duplicate_photos`, `suggest_photo_crop`, `check_image_safety` |

Each model, its size and its limits are described in [docs/README.md](docs/README.md).

## Requirements

- [uv](https://docs.astral.sh/uv/) (it also fetches Python 3.13 if you don't have it)
- Disk space for the models you use. They are downloaded **on first use**, from 1 MB up to about 640 MB each.
- Optional: `ffmpeg` and `ffprobe`, needed for M4A, AAC, WebM, MP4 and video input and for `create_video_clips`
  ([audio formats](docs/audio.md))

## Run it

The server speaks MCP over stdio. You normally don't run it by hand; your agent starts it. To try it:

```bash
uv run vulcanus          # from this folder, with a project environment
uvx --from . vulcanus    # or in a throwaway tool environment
```

### Options

| Option | Default | Meaning |
|---|---|---|
| `--memory-db PATH` (env `VULCANUS_MEMORY_DB`) | `~/.local/share/vulcanus/memory.db` | The one SQLite file holding long-term memory, shared by every project |
| `--no-embeddings` | off | Search tools with BM25 only. Skips the search-model download |
| `--auto-sweep` | off | Once a day, archive memories that faded. Reversible, never deletes |
| `--mode dynamic\|proxy\|both` | `both` | How found tools reach the agent: added to its tool list, only through `call_tool`, or both |
| `--top-k N` | 5 | Tools a search returns |
| `--max-loaded N` | 12 | Tools kept in the agent's list before the least recently used is dropped |
| `--config FILE` (env `MCP_LAZY_CONFIG`) | none | Front other MCP servers too, in the usual `{"mcpServers": {...}}` format |
| `--core-chars N` | 1500 | Room in the server instructions for pinned memories |

Pass options after the command, for example `claude mcp add vulcanus -- uvx --from <path> vulcanus --auto-sweep`.

## Develop

```bash
uv sync
uv run pytest
```

Library use, the memory protocol and each model's API are documented in [docs/](docs/README.md).
