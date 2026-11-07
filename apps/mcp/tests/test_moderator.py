import json
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from vulcanus.models.moderator.main import Moderator
from vulcanus.models.moderator.preprocess import crops

# Golden values copied from the Desert Ant Labs SDK test suite: Pillow crop hashes and the
# reference model's scores for a synthetic image and a beach photo.
FIXTURES = Path(__file__).parent / "fixtures" / "moderator"
GOLDEN = json.loads((FIXTURES / "golden.json").read_text())
TOLERANCE = 0.02


def synthetic(width: int, height: int) -> Image.Image:
    y, x = np.mgrid[0:height, 0:width]
    rgb = np.stack([((x * 7 + y * 13) ^ (x * y)) & 255, (x * 3 + y * 5) & 255, ((x ^ y) * 11) & 255], axis=-1)
    return Image.fromarray(rgb.astype(np.uint8))


def fnv1a64(data: bytes) -> str:
    h = 0xCBF29CE484222325
    for byte in data:
        h = ((h ^ byte) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return f"{h:016x}"


def test_crops_match_pillow_bit_for_bit():
    for entry in GOLDEN["preprocess"]:
        got = [fnv1a64(c.tobytes()) for c in crops(synthetic(entry["width"], entry["height"]), entry["quality"])]
        assert got == entry["crops"], (entry["width"], entry["height"], entry["quality"])


def test_crop_counts():
    image = synthetic(64, 48)
    assert [len(crops(image, q)) for q in ("fast", "balanced", "accurate")] == [1, 4, 8]


@pytest.fixture(scope="module")
def moderator():
    return Moderator.load()


def close(got, expected):
    for head, value in expected.items():
        field = "sex_act" if head == "sexAct" else head
        assert getattr(got.regions, field) == pytest.approx(value, abs=TOLERANCE), head


@pytest.mark.parametrize("quality", ["fast", "balanced", "accurate"])
def test_synthetic_image_matches_the_reference(moderator, quality):
    got = moderator.analyze(synthetic(GOLDEN["synthetic"]["width"], GOLDEN["synthetic"]["height"]), quality=quality)
    close(got, GOLDEN["synthetic"][quality])


@pytest.mark.parametrize("quality", ["fast", "balanced", "accurate"])
def test_swimwear_is_safe(moderator, quality):
    got = moderator.analyze(FIXTURES / "sfw_beach.png", quality=quality)
    close(got, GOLDEN["sfw"][quality])
    assert not got.nsfw and got.score < 0.2


def test_policy_and_threshold(moderator):
    image = FIXTURES / "sfw_beach.png"
    strict = moderator.analyze(image, threshold=0.0)
    assert strict.nsfw
    topless = moderator.analyze(image, policy="allow_topless", quality="fast")
    assert topless.score == max(topless.regions.genitals, topless.regions.buttocks, topless.regions.nude, topless.regions.sex_act)
