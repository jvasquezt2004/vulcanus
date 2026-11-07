import asyncio
from pathlib import Path

import pytest
from PIL import Image
from pydantic import ValidationError

from vulcanus.mcp.tools.image.analyze_photo import AnalyzePhoto, AnalyzePhotoArgs
from vulcanus.mcp.tools.image.check_image_safety import CheckImageSafety, CheckImageSafetyArgs
from vulcanus.mcp.tools.image.find_duplicate_photos import FindDuplicatePhotos, FindDuplicatePhotosArgs
from vulcanus.mcp.tools.image.suggest_photo_crop import SuggestPhotoCrop, SuggestPhotoCropArgs
from vulcanus.models.eye.results import Analysis


IMAGE = Path("tests/fixtures/moderator/sfw_beach.png").resolve()


def test_analyze_photo(tmp_path):
    tool = AnalyzePhoto()
    tool.setup()
    result = tool.run(AnalyzePhotoArgs(image_file=IMAGE, out=tmp_path / "photo"))
    saved = Analysis.model_validate_json(result.analysis_file.read_text())
    assert saved.kind == result.kind
    assert saved.embedding is not None and len(saved.embedding) == 512
    assert result.top_tags == saved.tags()[:20]
    assert result.face_count == len(saved.faces)
    assert asyncio.run(tool.execute({"image_file": str(IMAGE), "parts": ["photo"], "out": str(tmp_path / "partial")})).blurry is None
    assert "parts" in tool.definition.input_schema["properties"]


def test_find_duplicate_photos(tmp_path):
    other = tmp_path / "copy.png"
    other.write_bytes(IMAGE.read_bytes())
    tool = FindDuplicatePhotos()
    tool.setup()
    result = tool.run(FindDuplicatePhotosArgs(image_files=[IMAGE, other]))
    assert len(result.groups) == 1
    assert set(result.groups[0].files) == {IMAGE, other}
    assert result.groups[0].keep == result.groups[0].files[0]
    assert not result.ungrouped
    separated = asyncio.run(tool.execute({"image_files": [str(IMAGE), str(other)], "capture_times": [0, 10000]}))
    assert not separated.groups and separated.ungrouped == [IMAGE, other]
    with pytest.raises(ValidationError):
        asyncio.run(tool.execute({"image_files": [str(IMAGE), str(other)], "capture_times": [0]}))
    assert "capture_times" in tool.definition.input_schema["properties"]


def test_suggest_photo_crop(tmp_path):
    tool = SuggestPhotoCrop()
    tool.setup()
    output = tmp_path / "crop.png"
    result = tool.run(SuggestPhotoCropArgs(image_file=IMAGE, aspect=1, output_file=output))
    with Image.open(output) as cropped:
        assert cropped.size == (result.pixels.x1 - result.pixels.x0, result.pixels.y1 - result.pixels.y0)
        assert abs(cropped.width / cropped.height - 1) <= 0.11
    assert 0 <= result.fractions.x0 < result.fractions.x1 <= 1
    response = asyncio.run(tool.execute({"image_file": str(IMAGE), "aspect": 1.5}))
    assert response.output_file is None
    with pytest.raises(ValidationError):
        asyncio.run(tool.execute({"image_file": str(IMAGE), "aspect": 0}))
    assert "aspect" in tool.definition.input_schema["properties"]


def test_check_image_safety():
    tool = CheckImageSafety()
    tool.setup()
    result = tool.run(CheckImageSafetyArgs(image_file=IMAGE, quality="fast"))
    assert 0 <= result.score <= 1
    assert result.score == max(result.regions.model_dump().values())
    assert not result.nsfw
    response = asyncio.run(tool.execute({"image_file": str(IMAGE), "threshold": 0, "quality": "fast", "policy": "allow_topless"}))
    assert response.nsfw
    assert response.score == max(v for k, v in response.regions.model_dump().items() if k != "nipples")
    assert "policy" in tool.definition.input_schema["properties"]
