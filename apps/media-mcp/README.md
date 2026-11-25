# Media MCP

Local AI models for images and other media, as an MCP server and a command line. Files are processed on your machine;
each model is downloaded from Hugging Face on first use.

| Tool | Model | What it does |
|---|---|---|
| `remove_background` | [Eraser](https://huggingface.co/JvasquezT/eraser) (3.9 M parameters) | Cuts the main subject out of a photo into a transparent PNG, optionally saving the alpha mask |

**License note:** Eraser's weights are **CC BY-NC 4.0, non-commercial**.

## Runtimes

| Platform | Runtime | Downloads (16 MB) |
|---|---|---|
| macOS on Apple Silicon | [MLX](https://github.com/ml-explore/mlx) on the GPU | `mlx/model.safetensors` |
| Everything else, including Windows | [ONNX Runtime](https://onnxruntime.ai) on the CPU | `onnx/model.onnx` |

Platform markers in [`pyproject.toml`](pyproject.toml) install the right one; there is no extra to ask for. `MEDIA_MLX=0`
makes a Mac use ONNX Runtime. ONNX Runtime may still be installed on a Mac, because the shared toolkit's search uses it.

Models are pinned to one commit and kept in the Hugging Face cache.

**Telemetry:** ONNX Runtime sends telemetry by default, on macOS and Linux too. This server sets
`ORT_DISABLE_TELEMETRY=1` before ONNX Runtime starts (`onnxruntime.disable_telemetry_events()` alone does not stop it
writing a device ID and an event database). A test checks that no such files appear. It passes on macOS and Linux;
Windows has not been tested.

## Memory

Measured on macOS (Apple M5 Max) with the server running as the desktop starts it, after processing a 1536x1024 photo:

| Runtime | Before the first call | Idle after 11 photos | Peak |
|---|---:|---:|---:|
| MLX | 87 MB | 148 MB | 642 MB |
| ONNX Runtime (`MEDIA_MLX=0`) | 87 MB | 251 MB | 251 MB |

These are the `media` process alone, not the gateway. Linux and Windows have not been measured.

Three things keep it there: MLX returns its GPU buffers after each photo, ONNX Runtime runs without memory patterns, and
the manifest passes `--no-embeddings`. The last one matters most. After a call, the gateway's MCP client lists this
server's tools, and the toolkit answers any listing by loading its search model, about 800 MB that is never used behind
the desktop gateway, which searches by itself. Pass `--no-embeddings` in other setups behind a gateway too.

Tested on macOS (Apple Silicon, both runtimes) and Linux (ARM64). **Windows has not been run**: every dependency has a
prebuilt package for Windows x64, but on Windows ARM64 `cryptography`, which the MCP SDK needs, has none.

## Run it

You need [uv](https://docs.astral.sh/uv/), which also fetches Python 3.13. From the repository root:

```sh
uv sync --project apps/media-mcp
uv run --project apps/media-mcp media-mcp
```

The server speaks MCP over stdio, so an agent normally starts it. Like the other Vulcanus servers it shows `search_tools`
and `call_tool`; searching for "remove background" finds `media__remove_background`. Gateway options such as
`--no-embeddings` and `--mode proxy` are described in the [toolkit README](../../packages/mcp-toolkit/README.md).

**Vulcanus Desktop** discovers [`vulcanus-mcp.json`](vulcanus-mcp.json) in a checkout. Press **Refresh** in the
capability settings and keep **Media** enabled. Behind the desktop's gateway, each layer adds its server name, so the
tool is `media__media__remove_background`.

**Other MCP clients**, with an absolute path:

```sh
claude mcp add media --scope user -- uv run --project "$PWD/apps/media-mcp" media-mcp
```

Used directly like this, the toolkit loads its multilingual search model (a 470 MB download, about 800 MB of memory). Add
`--no-embeddings` after `media-mcp` for keyword search only.

To install the command on `PATH`, as a packaged desktop needs:

```sh
uv tool install --with ./packages/mcp-toolkit ./apps/media-mcp
```

## Command line

```sh
uv run --project apps/media-mcp media-mcp list
uv run --project apps/media-mcp media-mcp remove_background --help
uv run --project apps/media-mcp media-mcp remove_background --image-file "$PWD/photo.jpg"      # writes photo_cutout.png
```

The result is one line of JSON; exit codes are 0 (done), 1 (the tool failed) and 2 (it was called wrongly). As with the
other image tools, paths must be absolute. Each command loads the model again; the MCP server keeps it loaded.

## `remove_background`

| Argument | Default | |
|---|---|---|
| `image_file` | required | JPEG, PNG, WebP, GIF (first frame), BMP or TIFF. HEIC is not supported |
| `output_file` | `<name>_cutout.png` beside the input | Must end in `.png`. The default is numbered rather than replacing a file |
| `mask_file` | none | Also save the alpha matte as a grayscale PNG |
| `overwrite` | `false` | Allow replacing an `output_file` or `mask_file` you named. The input photo and files under default names are never replaced |

The result has the saved paths, the photo's size, the `backend` used and `foreground_fraction`, the share of pixels kept.
A value near 0 or 1 usually means no clear subject was found.

The cutout keeps the photo's full resolution, applies its EXIF rotation, keeps an RGB color profile (such as Display P3)
and keeps pixels that were already transparent transparent. Other metadata, including GPS position, is not copied. The
model sees a 512x512 version, so fine detail such as hair is soft at large sizes.

**Drives without safe file creation:** unless `overwrite` replaces a file you named, a result is created with a hard link
or an exclusive rename, so it appears complete and replaces nothing. macOS offers neither on **exFAT and FAT32** (USB
sticks, camera cards). Saving there fails with an explanation and leaves no file, including under the default name next
to the photo. Choose an `output_file` on another drive, or name `output_file` and set `overwrite`.

**Where it works well:** product photos and portraits with one clear subject. Busy scenes can leave grey haze or partial
objects, and it cannot be told which object to keep. See the
[model card](https://huggingface.co/JvasquezT/eraser#limitations) for benchmarks.

## Develop

```sh
cd apps/media-mcp
uv sync
uv run pytest        # downloads the model on the first run; a Mac tests both runtimes and compares them
```

### Layout

```
src/media_mcp/
  main.py              registers the tools and starts the server
  tools/               one file per tool
  models/<name>/       main.py (pinned weights, pre/post-processing), one runtime_*.py per runtime
  image_io.py          reading photos, writing PNGs
```

[`network_mlx.py`](src/media_mcp/models/eraser/network_mlx.py) is an unchanged copy of the model repository's
`model_mlx.py` at the pinned commit. To update the model, change `REVISION` in
[`models/eraser/main.py`](src/media_mcp/models/eraser/main.py), copy that commit's `model_mlx.py` over it, and run the
tests.

### Add a model

1. Create `models/<name>/` like `eraser`: `main.py` pins each runtime's files and does pre/post-processing. Import each
   runtime only inside the function that loads it.
2. **MLX:** copy the model's MLX definition in, and call `mx.eval(model.parameters())` after loading. MLX loads weights
   lazily on the loading thread, while the server runs calls on other threads. Copy the threading test in
   `tests/test_eraser.py` for the new model.
3. Add a `Tool` subclass in `tools/` with `heavy = True` for model work, and add it to the list in `main.py`.
4. Update the server instructions, the description in `vulcanus-mcp.json` and this README.
