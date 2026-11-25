import ctypes
import errno
import os
import sys

import numpy as np
import pytest
from PIL import Image

from media_mcp.image_io import load_photo, save_png

RGB_PROFILE = bytes(16) + b"RGB " + bytes(108)
CMYK_PROFILE = bytes(16) + b"CMYK" + bytes(108)


def test_save_refuses_to_replace_a_file_unless_told_to(tmp_path):
    path = tmp_path / "nested" / "mask.png"
    save_png(Image.new("L", (2, 2), 10), path, overwrite=False)
    with pytest.raises(FileExistsError):
        save_png(Image.new("L", (2, 2), 20), path, overwrite=False)
    assert Image.open(path).getpixel((0, 0)) == 10
    save_png(Image.new("L", (2, 2), 30), path, overwrite=True)
    assert Image.open(path).getpixel((0, 0)) == 30
    assert list(path.parent.iterdir()) == [path]  # no partial files, including after the refused write


def test_a_failed_save_leaves_nothing_behind(tmp_path):
    with pytest.raises(Exception):
        save_png(Image.new("CMYK", (2, 2)), tmp_path / "x.png", overwrite=False)
    assert list(tmp_path.iterdir()) == []


def test_load_applies_exif_rotation_and_drops_metadata(tmp_path):
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90 degrees clockwise to display
    exif[0x010F] = "camera maker"
    Image.new("RGB", (4, 2), (128, 128, 128)).save(tmp_path / "rotated.jpg", exif=exif)

    photo = load_photo(tmp_path / "rotated.jpg")

    assert photo.rgb.size == (2, 4)
    save_png(photo.rgb, tmp_path / "out.png", overwrite=False)
    assert dict(Image.open(tmp_path / "out.png").getexif()) == {}


def test_load_keeps_transparency_and_an_rgb_profile(tmp_path):
    Image.new("RGBA", (1, 1), (1, 2, 3, 40)).save(tmp_path / "in.png", icc_profile=RGB_PROFILE)
    photo = load_photo(tmp_path / "in.png")
    assert photo.rgb.getpixel((0, 0)) == (1, 2, 3)
    assert photo.alpha.getpixel((0, 0)) == 40
    assert photo.icc_profile == RGB_PROFILE


def test_load_reads_palette_transparency(tmp_path):
    image = Image.new("P", (1, 1), 0)
    image.putpalette([9, 9, 9])
    image.save(tmp_path / "in.gif", transparency=0)
    assert load_photo(tmp_path / "in.gif").alpha.getpixel((0, 0)) == 0


def test_a_profile_for_another_color_space_is_not_carried_over(tmp_path):
    Image.new("CMYK", (1, 1)).save(tmp_path / "in.jpg", icc_profile=CMYK_PROFILE)
    photo = load_photo(tmp_path / "in.jpg")
    assert photo.icc_profile is None
    save_png(photo.rgb, tmp_path / "out.png", overwrite=False, icc_profile=photo.icc_profile)
    assert "icc_profile" not in Image.open(tmp_path / "out.png").info


def test_16_bit_grayscale_is_scaled_not_clipped(tmp_path):
    Image.fromarray(np.array([[0, 32896, 65535]], dtype=np.uint16)).save(tmp_path / "deep.png")
    assert [load_photo(tmp_path / "deep.png").rgb.getpixel((x, 0))[0] for x in range(3)] == [0, 128, 255]


def test_16_bit_transparency_survives_the_conversion_to_8_bits(tmp_path):
    # 1000 and 1001 both scale to 4, so only the original samples can tell the transparent one apart.
    Image.fromarray(np.array([[1000, 1001, 60000]], dtype=np.uint16)).save(tmp_path / "deep.png", transparency=1000)
    photo = load_photo(tmp_path / "deep.png")
    assert [photo.alpha.getpixel((x, 0)) for x in range(3)] == [0, 255, 255]
    assert [photo.rgb.getpixel((x, 0))[0] for x in range(3)] == [4, 4, 233]


def _without_hard_links(monkeypatch):
    def link(*_):
        raise OSError(errno.ENOTSUP, os.strerror(errno.ENOTSUP))

    monkeypatch.setattr(os, "link", link)


@pytest.mark.skipif(sys.platform not in ("darwin", "linux"), reason="Windows does not use hard links to save")
def test_without_hard_links_an_exclusive_rename_still_never_replaces(tmp_path, monkeypatch):
    """The real system call; only the hard link is made to fail."""
    _without_hard_links(monkeypatch)
    path = tmp_path / "out.png"

    save_png(Image.new("L", (2, 2), 10), path, overwrite=False)
    with pytest.raises(FileExistsError):
        save_png(Image.new("L", (2, 2), 20), path, overwrite=False)

    assert Image.open(path).getpixel((0, 0)) == 10
    assert list(tmp_path.iterdir()) == [path]


@pytest.mark.skipif(os.name == "nt", reason="Windows renames without replacing by itself")
def test_a_drive_without_either_fails_and_creates_nothing(tmp_path, monkeypatch):
    """macOS answers ENOTSUP to both on exFAT and FAT32."""
    _without_hard_links(monkeypatch)

    class Unsupported:
        def renamex_np(self, *_):
            ctypes.set_errno(errno.ENOTSUP)
            return -1

        renameat2 = renamex_np

    monkeypatch.setattr(ctypes, "CDLL", lambda *_, **__: Unsupported())

    with pytest.raises(OSError, match="exFAT"):
        save_png(Image.new("L", (2, 2)), tmp_path / "out.png", overwrite=False)

    assert list(tmp_path.iterdir()) == []
