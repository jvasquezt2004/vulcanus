"""The real model, on every runtime this machine can use. The first run downloads about 16 MB per runtime."""

from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pytest
from PIL import Image, ImageDraw

from media_mcp.models.eraser import Eraser
from media_mcp.models.eraser.main import default_backend, to_input, to_mask

# ONNX Runtime is a development dependency everywhere, so a Mac tests both runtimes.
BACKENDS = ["onnx", "mlx"] if default_backend() == "mlx" else ["onnx"]


def disc_scene() -> Image.Image:
    """A red disc on a plain background: an unambiguous subject, so the matte has a known right answer."""
    image = Image.new("RGB", (640, 480), (175, 185, 180))
    ImageDraw.Draw(image).ellipse((180, 100, 460, 380), fill=(215, 45, 30))
    return image


def test_input_is_channels_first_in_unit_range():
    batch = to_input(Image.new("RGB", (40, 10), (255, 0, 51)))
    assert batch.shape == (1, 3, 512, 512) and batch.dtype == np.float32
    assert [float(batch[0, channel].min()) for channel in range(3)] == pytest.approx([1.0, 0.0, 0.2])


def test_mask_rejects_wrong_shapes_and_nan():
    with pytest.raises(RuntimeError, match="shape"):
        to_mask(np.zeros((1, 1, 8, 8), np.float32))
    with pytest.raises(RuntimeError, match="not numbers"):
        to_mask(np.full((1, 1, 512, 512), np.nan, np.float32))


def test_media_mlx_0_forces_onnx(monkeypatch):
    monkeypatch.setenv("MEDIA_MLX", "0")
    assert default_backend() == "onnx"


@pytest.mark.parametrize("backend", BACKENDS)
def test_removes_the_background_around_a_clear_subject(backend):
    mask = Eraser.load(backend).matte(disc_scene())
    assert mask.mode == "L" and mask.size == (640, 480)
    assert mask.getpixel((320, 240)) > 200
    for corner in [(10, 10), (629, 10), (10, 469), (629, 469)]:
        assert mask.getpixel(corner) < 40, corner


@pytest.mark.parametrize("backend", BACKENDS)
def test_a_model_loaded_on_one_thread_works_on_others(backend):
    """The MCP toolkit gives each call to whichever worker thread is free."""
    with ThreadPoolExecutor(1) as loader, ThreadPoolExecutor(1) as first, ThreadPoolExecutor(1) as second:
        eraser = loader.submit(Eraser.load, backend).result()
        masks = [pool.submit(eraser.matte, disc_scene()).result() for pool in (first, second, loader, first)]
    masks.append(eraser.matte(disc_scene()))
    assert all(np.array_equal(np.asarray(mask), np.asarray(masks[0])) for mask in masks)


@pytest.mark.skipif("mlx" not in BACKENDS, reason="needs Apple Silicon")
def test_mlx_matches_onnx():
    batch = to_input(disc_scene())
    difference = np.abs(Eraser.load("mlx").alpha(batch) - Eraser.load("onnx").alpha(batch))
    print(f"MLX against ONNX Runtime: mean absolute difference {difference.mean():.3g}, largest {difference.max():.3g}")
    # One step of an 8-bit alpha channel is 3.9e-3.
    assert difference.mean() < 1e-4
    assert difference.max() < 3.9e-3
