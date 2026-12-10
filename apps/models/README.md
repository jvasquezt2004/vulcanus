# vulcanus-models

An MCP server (and same-program CLI) that gives a coding agent **small models that run on your machine**:
speech to text, speech cleanup, language and speaker detection, personal-data redaction, photo analysis and
more. It is a thin layer over the [Desert Ant Labs](https://desertant.com/) JavaScript SDK
(`@desert-ant-labs/*`): the models, their native runtime and their pipelines are Desert Ant's; this package
adds the tool contract, file handling and process isolation.

Nothing is sent to a cloud service except the SDK's anonymous license events (see [Licensing](#licensing)).
Model files are downloaded from Hugging Face on first use and cached.

It replaces the Python `apps/mcp` server, which carried hand-written ports of the same models.

## Tools

17 tools under the `vulcanus` server id, so the gateway names stay `vulcanus__<tool>`:

| Area | Tools |
|---|---|
| Audio | `transcribe_audio`, `get_word_timestamps`, `detect_language`, `identify_speakers`, `find_filler_sounds`, `enhance_speech` |
| Text | `detect_text_language`, `detect_toxic_content`, `redact_personal_data`, `restore_personal_data`, `suggest_emoji`, `classify_topics`, `summarize_channel_topics` |
| Images | `analyze_photo`, `find_duplicate_photos`, `suggest_photo_crop`, `check_image_safety` |

| Model | Used by | Download |
|---|---|---:|
| Voz (Parakeet TDT 0.6B v3) | `transcribe_audio`, `get_word_timestamps` | 640 MB |
| Ear | `detect_language`, `get_word_timestamps` | 11 MB |
| Align | `get_word_timestamps` | 1 MB |
| Who | `identify_speakers` | 99 MB |
| Uhm | `find_filler_sounds` | 45 MB |
| Clear | `enhance_speech` | 24 MB |
| Tongue | `detect_text_language` | ships with the package |
| Toxic | `detect_toxic_content` | 100 MB |
| Redact | `redact_personal_data` | 24 MB |
| Emo | `suggest_emoji` | 11 MB |
| Gist | `classify_topics`, `summarize_channel_topics` | 81 MB |
| Eye | `analyze_photo`, `find_duplicate_photos`, `suggest_photo_crop` | 64 MB |
| Moderator | `check_image_safety` | 9 MB |

Paths are absolute. Tools that write files (transcripts, enhanced audio, crops, redaction mappings) write next
to the input unless given `out` / `output_file`; redaction mappings are owner-only (0600).

### Differences from the Python server

- `create_video_clips` is gone (the Clips model has no JavaScript package yet).
- `enhance_speech` has no `style` argument and reports `target_loudness_lufs`.
- `detect_toxic_content` has no `language`/`engine` choice: the SDK picks the model.
- `classify_topics` has no `english_only` flag.
- No MLX path: the SDK's native core does its own acceleration.

## Requirements

- [Bun](https://bun.sh) 1.3+ and `bun install` at the repository root (it is a workspace package).
- **macOS on Apple silicon, or Linux x64/arm64.** The SDK's native builds exist only for those. Anywhere else
  (Windows, Intel Macs) the desktop shows the capability as unavailable.
- `ffmpeg` on PATH for audio that is not WAV (MP3, M4A, FLAC, Ogg, video files). WAV is decoded in-process.
- Disk space for the models you use (table above). The cache lives in the platform cache folder
  (`~/Library/Caches/desert-ant-models` on macOS); `DAL_CACHE_ROOT` moves it.

## Run it

```bash
cd apps/models
bun src/index.ts                       # MCP over stdio (what agents and the gateway start)
bun src/index.ts list                  # the tools
bun src/index.ts transcribe_audio --help
bun src/index.ts detect_text_language --text "kann ich das haben"
bun src/index.ts catalog --file catalog.json   # regenerate the committed catalog (bun run catalog)
```

`redact-texts` is the command the memory servers use for `memory_recall(redact=true)`: JSON `{"texts": [...]}` on
stdin, each text redacted on its own, placeholders shared across all of them, nothing written to disk:

```bash
echo '{"texts": ["Ana Pérez lives in London", "Ana Pérez"]}' | bun src/index.ts redact-texts
# {"texts":["[GIVEN_NAME_1] [SURNAME_1] lives in [CITY_1]","[GIVEN_NAME_1] [SURNAME_1]"]}
```

Add it to an agent directly (17 tools visible) or, as the desktop does, behind `vulcanus-gateway` so the agent
finds tools with `search_tools`:

```bash
claude mcp add vulcanus --scope user -e DESERT_ANT_API_KEY=... -- bun run "$PWD/apps/models/src/index.ts"
```

`bun run build` writes a minified `dist/` (index + worker); the desktop prefers `dist/index.js` when present.

## How it runs

Each model runs in **its own worker process** (`src/worker.ts`), started on first use and kept warm. The
native SDK libraries cannot share a process (their Objective-C classes collide), and a separate process also
means a crash or a cancelled request only costs that model: cancelling a call kills its worker, and the next
call starts a fresh one. A worker idle for `VULCANUS_IDLE_UNLOAD_SECONDS` (default 600, `0` keeps it) is
stopped and its memory returned. Long calls report MCP progress.

| Variable | |
|---|---|
| `DESERT_ANT_API_KEY` | Your key from platform.desertant.com. The desktop apps set it from Settings → Capabilities. |
| `VULCANUS_IDLE_UNLOAD_SECONDS` | Idle seconds before a model worker stops (default 600). |
| `DAL_CACHE_ROOT` | Where the SDK caches downloaded weights. |

## Licensing

The models are released under the [Desert Ant Labs Source-Available License](https://license.desertant.com/):
free below 100,000 monthly active devices per platform, with attribution; a commercial license above that.
Voz runs NVIDIA's Parakeet TDT 0.6B v3 (CC BY 4.0); Clear is DeepFilterNet 3 (MIT) fine-tuned by Desert Ant.

The SDK counts devices by sending an anonymous license event to `events.desertant.com` when a model loads.
With `DESERT_ANT_API_KEY` set those events are attributed to your account; without it the SDK runs in
development mode. Distributing a build to other people should set a key.

## Tests

```bash
bun test                                         # contract, CLI, MCP and worker pool (no downloads)
VULCANUS_LIVE_MODELS=1 bun test test/live.test.ts  # every tool against the real models (~1.3 GB download)
bunx tsc --noEmit
```
