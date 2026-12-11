# Image processing

A Bun CLI for processing images on this machine, for coding agents. It starts with one command, background removal
through a local model, and is meant to grow. It replaces the Python `media-mcp` server.

| Command | Model | What it does |
|---|---|---|
| `remove_background` | [Eraser](https://huggingface.co/JvasquezT/eraser) (3.9 M parameters, 16 MB) | Cuts the main subject out of a photo into a transparent PNG, optionally saving the alpha mask |

**License note:** Eraser's weights are **CC BY-NC 4.0, non-commercial**.

## Run it

From the repository root, once: `bun install`. Then:

```sh
bun apps/image-processing/src/index.ts list
bun apps/image-processing/src/index.ts remove_background --help
bun apps/image-processing/src/index.ts remove_background --image-file photo.jpg     # writes photo_cutout.png
```

Every command follows the shared `vulcanus-kit` CLI contract: `list`, `<command> --help`, `--json` for all arguments at
once, one line of JSON on stdout, and exit codes 0 (done), 1 (the command failed) and 2 (it was called wrongly).
Relative paths are taken from the working folder.

**Vulcanus Desktop** discovers [`vulcanus-capability.json`](vulcanus-capability.json) in a checkout and runs it on the
host with Bun (`vulcanus-image-processing` on PATH wins). The [image-processing skill](../../skills/image-processing/SKILL.md)
tells agents when to use it. It runs on darwin-arm64, linux-x64 and linux-arm64 (the native builds of ONNX Runtime
and sharp that the release ships).

## `remove_background`

| Argument | Default | |
|---|---|---|
| `--image-file` | required | JPEG, PNG, WebP, GIF (first frame), BMP or TIFF. HEIC is not supported |
| `--output-file` | `<name>_cutout.png` beside the input | Must end in `.png`. The default is numbered rather than replacing a file |
| `--mask-file` | none | Also save the alpha matte as a grayscale PNG |
| `--overwrite` | off | Allow replacing an output or mask file you named. The input photo and files under default names are never replaced |

The result has the saved paths, the photo's size and `foreground_fraction`, the share of pixels kept. A value near 0 or
1 usually means no clear subject was found.

The cutout keeps the photo's full resolution, applies its EXIF rotation, keeps an RGB colour profile (such as Display P3)
with the pixels as stored, and keeps pixels that were already transparent transparent. Other metadata, including GPS
position, is not copied. The model sees a 512x512 version, so fine detail such as hair is soft at large sizes. A
3840x2568 photo takes about 0.6 s on an Apple M5 Max (ONNX Runtime on the CPU).

**Drives without safe file creation:** unless `--overwrite` replaces a file you named, a result is created with a hard
link or an exclusive rename, so it appears complete and replaces nothing. macOS offers neither on **exFAT and FAT32**
(USB sticks, camera cards). Saving there fails with an explanation and leaves no file. Choose an output on another
drive, or name `--output-file` and set `--overwrite`.

**Where it works well:** product photos and portraits with one clear subject. Busy scenes can leave grey haze or partial
objects, and it cannot be told which object to keep. See the [model card](https://huggingface.co/JvasquezT/eraser#limitations).

## Models and privacy

Weights are pinned to one commit and checksum, downloaded from Hugging Face on first use into the standard Hugging Face
cache (`HF_HUB_CACHE`, `HF_HOME`, or `~/.cache/huggingface/hub`; shared with Python's `huggingface_hub`).
`HF_HUB_OFFLINE=1` never downloads.

**Telemetry:** ONNX Runtime writes a device ID and an event database into the home folder unless
`ORT_DISABLE_TELEMETRY=1` is set when the process starts. The desktops set it for every host process; run on its own,
a command that loads a model restarts itself with it. A test checks that no such files appear.

## Develop

```sh
cd apps/image-processing
bun test            # the model test downloads 16 MB on the first run
bunx tsc --noEmit
```

```
src/
  cli.ts                 the command list (TOOLS) and which ones load a model (MODEL_TOOLS)
  tools/<command>.ts     one file per command: its zod schema, description and run()
  models/<name>.ts       pinned weights, pre/post-processing, the ONNX Runtime session
  models/hub.ts          one pinned Hugging Face file, checksum-verified
  photo.ts, bmp.ts       reading photos (sharp, plus a small BMP reader), writing PNGs with their colour profile
  files.ts               default names and saving that never replaces a file by accident
```

### Add a command

1. Add `src/tools/<command>.ts` exporting a `CliTool` (copy `remove-background.ts`: a zod schema with a description per
   field, a result schema, and `run`), and add it to `TOOLS` in `cli.ts`. If it loads ONNX Runtime, add its name to
   `MODEL_TOOLS`.
2. A model goes in `src/models/<name>.ts`: pin the file with a `HubFile` (repository, commit, path, SHA-256), load the
   session lazily inside the command.
3. Add tests, and update this README, the skill, the manifest description and the release `smoke` if needed.
