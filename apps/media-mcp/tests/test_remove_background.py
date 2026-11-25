"""The tool's rules about files, with a stand-in for the model."""

import os

import pytest
from PIL import Image
from pydantic import ValidationError

from media_mcp.models.eraser import Eraser
from media_mcp.tools.remove_background import RemoveBackground


class LeftHalf:
    """Keeps the left half of any photo."""

    backend = "onnx"

    def matte(self, photo):
        mask = Image.new("L", photo.size, 0)
        mask.paste(255, (0, 0, photo.width // 2, photo.height))
        return mask


@pytest.fixture
def tool(monkeypatch):
    monkeypatch.setattr(Eraser, "load", classmethod(lambda cls, *args, **kwargs: LeftHalf()))
    return RemoveBackground()


@pytest.fixture
def photo(tmp_path):
    path = tmp_path / "my.photo.jpg"
    Image.new("RGB", (8, 4), (200, 10, 10)).save(path)
    return path


def test_saves_a_cutout_and_a_mask(tool, photo, tmp_path):
    result = tool.call({"image_file": str(photo), "mask_file": str(tmp_path / "mask.png")})

    assert result.output_file == tmp_path / "my.photo_cutout.png"
    assert (result.width, result.height, result.foreground_fraction, result.backend) == (8, 4, 0.5, "onnx")
    cutout = Image.open(result.output_file)
    assert cutout.mode == "RGBA"
    assert (cutout.getpixel((0, 0))[3], cutout.getpixel((7, 0))[3]) == (255, 0)
    assert Image.open(result.mask_file).mode == "L"


def test_the_default_name_never_replaces_a_file(tool, photo, tmp_path):
    names = [tool.call({"image_file": str(photo)}).output_file.name for _ in range(3)]
    assert names == ["my.photo_cutout.png", "my.photo_cutout_2.png", "my.photo_cutout_3.png"]
    taken_by_mask = tmp_path / "my.photo_cutout_4.png"
    assert tool.call({"image_file": str(photo), "mask_file": str(taken_by_mask)}).output_file.name == "my.photo_cutout_5.png"


def test_existing_transparency_is_kept(tool, tmp_path):
    source = Image.new("RGBA", (4, 1), (1, 2, 3, 255))
    source.putpixel((0, 0), (1, 2, 3, 0))
    source.save(tmp_path / "in.png")

    cutout = Image.open(tool.call({"image_file": str(tmp_path / "in.png")}).output_file)

    assert [cutout.getpixel((x, 0))[3] for x in range(4)] == [0, 255, 0, 0]


@pytest.mark.parametrize("arguments", [
    {},
    {"image_file": "photo.png"},
    {"image_file": "{photo}", "output_file": "relative.png"},
    {"image_file": "{photo}", "output_file": "{folder}/a.jpg"},
    {"image_file": "{photo}", "mask_file": "{folder}/a.jpg"},
    {"image_file": "{photo}", "overwite": True},
])
def test_malformed_arguments_are_rejected_by_the_schema(tool, photo, arguments):
    filled = {k: v.format(photo=photo, folder=photo.parent) if isinstance(v, str) else v for k, v in arguments.items()}
    with pytest.raises(ValidationError):
        tool.call(filled)


def test_files_are_protected(tool, photo, tmp_path):
    taken = tmp_path / "taken.png"
    taken.write_bytes(b"keep me")
    fresh = tmp_path / "fresh.png"
    original = photo.read_bytes()

    def refused(**arguments):
        with pytest.raises(ValueError) as error:
            tool.call({"image_file": str(photo), **{k: str(v) if k != "overwrite" else v for k, v in arguments.items()}})
        return str(error.value)

    assert "already exists" in refused(output_file=taken)
    assert "already exists" in refused(mask_file=taken)
    assert "is a folder" in refused(output_file=_folder(tmp_path / "dir.png"))
    assert "differ" in refused(output_file=fresh, mask_file=fresh)
    assert "differ" in refused(output_file=fresh, mask_file=tmp_path / "FRESH.png")
    assert taken.read_bytes() == b"keep me" and not fresh.exists()

    tool.call({"image_file": str(photo), "output_file": str(taken), "overwrite": True})
    assert Image.open(taken).mode == "RGBA"
    assert photo.read_bytes() == original


@pytest.mark.parametrize("alias", ["same path", "through ..", "symlink", "hard link"])
def test_the_input_photo_is_never_replaced(tool, tmp_path, alias):
    source = tmp_path / "photo.png"
    Image.new("RGB", (4, 4)).save(source)
    original = source.read_bytes()
    (tmp_path / "sub").mkdir()
    target = {"same path": source, "through ..": tmp_path / "sub" / ".." / "photo.png",
              "symlink": tmp_path / "link.png", "hard link": tmp_path / "hard.png"}[alias]
    if alias == "symlink":
        try:
            target.symlink_to(source)
        except OSError:
            pytest.skip("this system does not allow creating symlinks")
    if alias == "hard link":
        os.link(source, target)

    with pytest.raises(ValueError, match="input photo"):
        tool.call({"image_file": str(source), "output_file": str(target), "overwrite": True})
    assert source.read_bytes() == original


def test_a_missing_input_and_a_broken_image_are_errors(tool, tmp_path):
    with pytest.raises(ValueError, match="no file"):
        tool.call({"image_file": str(tmp_path / "missing.png")})
    (tmp_path / "broken.png").write_bytes(b"not an image")
    with pytest.raises(OSError, match="cannot identify image"):
        tool.call({"image_file": str(tmp_path / "broken.png")})
    assert sorted(p.name for p in tmp_path.iterdir()) == ["broken.png"]


def _folder(path):
    path.mkdir()
    return path
