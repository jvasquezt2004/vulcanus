# vulcanus-ffmpef

A video and audio editing CLI for coding agents over a **bundled ffmpeg binary** (`ffmpeg-static`, so no system
ffmpeg is needed): 28 scripts as tested, argument-validated commands instead of improvised filtergraphs. Bun/TS,
one dependency; the [video-editing skill](../../skills/video-editing/SKILL.md) tells agents when to use it, and the
`vulcanus` model tools (transcription, word timestamps, filler sounds) feed its caption pipeline.

Call format: `ffmpef <file> --<script> [options]`; generators like `--background` start with their flag. The output
path goes to stdout, diagnostics to stderr; exit codes 0 success, 1 execution failure, 2 invalid arguments. The
default output is `<stem>_<script><ext>` next to the input (`-o` overrides).

| Scripts | |
|---|---|
| Cut, time, loop | `cut` (segments/join, stream copy or `--accurate`), `fit` (duration, aspect, rotate, zoom), `tempo`, `loop` (boomerang, crossfades), `reverse` |
| Frame | `crop`, `color` (HDR→SDR, LUTs, correction), `deinterlace`, `check-interlace`, `stabilize` (vidstab two-pass) |
| Captions | `caption` (SRT or word-cue JSON, karaoke), `convert` (word cues → ASS) |
| Audio | `voice`, `denoise` (hqdn3d/afftdn), `music` (ducked beds), `replace`, `extract`, `loudness` (two-pass EBU R128 or measure-only), `eq`, `downmix`, `stereo-widen`, `channel`, `track` |
| Composite | `broll` (cutaways), `grid` (cols×rows walls), `redact` (blur/pixelate/delogo), `background` (generators) |
| Delivery | `export` (platform and master presets; `--export --list`) |

```bash
cd apps/ffmpef
bun src/index.ts list                       # every script and its options
bun src/index.ts clip.mp4 --cut --start 1:20 --end 2:05
bun src/index.ts clip.mp4 --loudness --measure-only
bun test && bunx tsc --noEmit
```

Each script lives in its own feature folder (`cut/`, `grid/`, `loudness/`, …) with its tests in `test/`; shared
plumbing (option parsing, the bundled binary, probing, filter-path escaping) is in `src/shared.ts`. Scripts
re-encode through the filtergraph by default — stream-copy fast paths are opt-in (`--cut`, `--color --retag`,
`--deinterlace --only-interlaced`).

The desktop discovers it from `vulcanus-capability.json` (a CLI capability): `vulcanus-ffmpef` on PATH, or `bun run`
on this checkout. Releases ship it as `vulcanus-ffmpef` (see `scripts/release`).
