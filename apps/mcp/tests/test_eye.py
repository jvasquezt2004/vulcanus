import json
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from vulcanus.models.eye import decode, preprocess
from vulcanus.models.eye.main import Eye
from vulcanus.models.eye.results import Analysis, Box, Crop, Detection, DuplicateRule, Face, Point, Pose, Scores, best, duplicates, similar
from vulcanus.models.eye.tagspec import FaceInput, TagSpec

# Fixtures and expected values come from the Desert Ant Labs SDK test suite: Pillow-exact model inputs for synthetic
# images, 60 cases of raw outputs with the tag confidences the reference evaluator gives, and the analysis of a
# public-domain beach photo (stored as raw grey bytes) through the same model file.
FIXTURES = Path(__file__).parent / "fixtures" / "eye"
GOLDEN = json.loads((FIXTURES / "eye_golden.json").read_text())


def synthetic(width: int, height: int) -> Image.Image:
    y, x = np.mgrid[0:height, 0:width]
    rgb = np.stack([((x * 7 + y * 13) ^ (x * y)) & 255, (x * 3 + y * 5) & 255, ((x ^ y) * 11) & 255], axis=-1)
    return Image.fromarray(rgb.astype(np.uint8))


def fnv1a32(data: bytes) -> int:
    h = 0x811C9DC5
    for b in data:
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return h


def test_every_model_input_matches_pillow_bit_for_bit():
    for g in GOLDEN["preprocess"]:
        image = synthetic(g["width"], g["height"])
        label = f"{g['width']}x{g['height']}"
        assert fnv1a32(preprocess.centre_crop(image).tobytes()) == g["centre"], f"centre {label}"
        assert fnv1a32(preprocess.squash(image).tobytes()) == g["squash"], f"squash {label}"
        assert fnv1a32(preprocess.letterbox(image)[0].tobytes()) == g["letterbox"], f"letterbox {label}"
        assert fnv1a32(preprocess.face_crop(image, tuple(g["face_box"])).tobytes()) == g["face"], f"face {label}"
        gray, function = preprocess.sharp(image)
        assert function == g["sharp_function"], f"sharp shape {label}"
        assert fnv1a32(gray.tobytes()) == g["sharp"], f"sharp {label}"


# --- tags, without the model ------------------------------------------------------------------------------------


def test_tags_match_the_reference_evaluator():
    cases = json.loads((FIXTURES / "eye_tag_cases.json").read_text())
    spec = TagSpec(cases["spec"])
    assert len(cases["cases"]) >= 50
    for n, case in enumerate(cases["cases"]):
        faces = [
            FaceInput(
                Box(x0=f["box"][0], y0=f["box"][1], x1=f["box"][2], y1=f["box"][3]), f["confidence"], f["is_real"],
                {"eyes_open": f["eyes_open"], "smile": f["smile"], "looking": f["looking"], "quality": f["quality"]}
                | {f"expression.{k}": v for k, v in f["expression"].items()},
            )
            for f in case["faces"] or []
        ] if case["faces"] is not None else None  # fmt: skip
        tags, face_tags = spec.evaluate(case["outputs"], case["sharpness"], faces, case["width"], case["height"])
        want = case["expect"]
        assert set(tags) == set(want["tags"]), f"case {n}: which tags were computed"
        assert max((abs(tags[k] - v) for k, v in want["tags"].items()), default=0) < 1e-4, f"case {n}"
        assert len(face_tags or []) == len(want["faces"] or []), f"case {n}: faces"
        for got, expected in zip(face_tags or [], want["faces"] or []):
            assert all(abs(got[k] - v) < 1e-4 for k, v in expected.items()), f"case {n}: face tags"


def test_nms_drops_contained_weaker_boxes():
    def c(label, conf, b):
        return decode.Candidate(label, conf, *b)

    kept = decode.nms(
        [c(0, 0.9, [0, 0, 1, 1]), c(0, 0.3, [0.1, 0.1, 0.4, 0.4]), c(0, 0.6, [0.5, 0.5, 0.8, 0.8]), c(1, 0.2, [0.1, 0.1, 0.4, 0.4]), c(0, 0.85, [0.02, 0, 1, 1])],
        iou_threshold=0.3,
        contain=0.6,
    )
    assert [k.confidence for k in kept] == [0.9, 0.6, 0.2]  # a weak box inside a stronger one goes; another label stays


def test_softmax_is_stable():
    p = decode.softmax([1000, 1000, -1000])
    assert abs(p[0] - 0.5) < 1e-12 and abs(p[1] - 0.5) < 1e-12 and p[2] < 1e-12


# --- results and photo collections --------------------------------------------------------------------------------


def analysis(tags, embedding=None, keeper=0.5, crops=None, width=4032, height=3024):
    face = Face(box=Box(x0=0.4, y0=0.3, x1=0.5, y1=0.45), detection_confidence=0.9, landmarks=[Point(x=0.43, y=0.35)], pose=Pose(yaw=3, pitch=-2, roll=1), quality=0.7, confidences={"smiling": 0.8})
    return Analysis(
        model="eye@test", width=width, height=height, confidences=tags, kind="photo", scores=Scores(aesthetic=0.6, keeper=keeper, cover=0.4),
        embedding=embedding, people=[Detection(label="person", confidence=0.8, box=Box(x0=0.3, y0=0.2, x1=0.6, y1=0.9))], pets=[], faces=[face], crops=crops,
        duplicates=DuplicateRule(similarity=0.9, window_seconds=29, window_seconds_people=17),
    )  # fmt: skip


def test_the_same_two_cutoffs_work_for_every_tag():
    a = analysis({"dog": 0.55, "beach": 0.95, "blurry": 0.2})
    assert a.has("dog") and not a.has("dog", "strict") and a.has("beach", "strict")
    assert not a.has("blurry") and not a.has("cat")
    assert a.tags() == ["beach", "dog"] and a.tags("strict") == ["beach"]
    assert a.confidence("cat") is None


def test_an_analysis_round_trips_through_json():
    a = analysis({"dog": 0.7, "group_shot": 1}, embedding=[0.6, 0.8])
    b = Analysis.model_validate_json(a.model_dump_json())
    assert b.confidences == a.confidences and b.embedding == a.embedding and b.scores == a.scores and b.faces == a.faces
    assert b.details is None and b.duplicates == a.duplicates


def test_duplicates_group_similar_photos_taken_close_together():
    near = analysis({}, embedding=[1, 0], keeper=0.2)
    nearer = analysis({}, embedding=[0.99, 0.141], keeper=0.9)
    other = analysis({}, embedding=[0, 1])
    photos = [near, other, nearer]
    assert duplicates(photos) == [[2, 0]]  # the better keeper first
    assert duplicates(photos, dates=[0, 5, 10]) == [[2, 0]]
    assert duplicates(photos, dates=[0, 5, 3600]) == []  # an hour apart is not a duplicate
    assert best(photos) == 2 and best([]) is None
    blink = analysis({"eyes_closed": 0.8}, embedding=[1, 0], keeper=0.99)
    assert best([blink, near]) == 1  # closed eyes lose to a lower keeper score
    assert [i for i, _ in similar(near, photos, limit=2)] == [0, 2]


def test_best_crop_keeps_the_aspect_and_stays_inside():
    a = analysis({}, crops=[Crop(box=Box(x0=0.1, y0=0.1, x1=0.6, y1=0.9), score=2), Crop(box=Box(x0=0, y0=0, x1=1, y1=0.75), score=1)], width=1000, height=750)
    square = a.best_crop(1)
    assert square and abs(square.width * 1000 / (square.height * 750) - 1) < 0.11
    banner = a.best_crop(3)
    assert banner and abs(banner.width * 1000 / (banner.height * 750) - 3) < 1e-9
    assert banner.x0 >= 0 and banner.y0 >= 0 and banner.x1 <= 1 and banner.y1 <= 1


# --- with the real model ------------------------------------------------------------------------------------------


@pytest.fixture(scope="module")
def eye():
    return Eye.load()


@pytest.fixture(scope="module")
def beach():
    f = GOLDEN["fixture"]
    gray = np.fromfile(FIXTURES / "eye_fixture.gray", dtype=np.uint8).reshape(f["height"], f["width"])
    return Image.fromarray(gray).convert("RGB")


def correlation(a, b):
    return float(np.corrcoef(np.asarray(a, float), np.asarray(b, float))[0, 1])


def iou(a: Box, b: list[float]) -> float:
    ix, iy = max(0, min(a.x1, b[2]) - max(a.x0, b[0])), max(0, min(a.y1, b[3]) - max(a.y0, b[1]))
    inter = ix * iy
    union = a.width * a.height + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def close(got, want, tolerance, name):
    assert set(got) == set(want), f"{name}: names"
    worst = max(abs(got[k] - v) for k, v in want.items())
    assert worst < tolerance, f"{name}: worst difference {worst}"


def test_the_beach_photo_matches_the_reference(eye, beach):
    want = GOLDEN["fixture"]["analysis"]
    result = eye.analyze(beach)
    photo, layout, faces, sharp = (result.details[k] for k in ("photo", "layout", "faces", "sharpness"))

    # tags: the same decision at 0.5 and 0.9, unless either side is within 0.1 of the cutoff
    assert set(result.confidences) == set(want["tags"]["tags"])
    for key, w in want["tags"]["tags"].items():
        g = result.confidences[key]
        for cut in (0.5, 0.9):
            if (g >= cut) != (w >= cut):
                assert abs(g - cut) <= 0.1 or abs(w - cut) <= 0.1, f"tag {key}: {g} vs {w}"
    assert result.kind and result.scores and len(result.embedding or []) == 512 and result.crops

    assert float(np.dot(photo["embedding"], want["photo"]["embedding"])) > 0.98
    for name in ("type", "reject", "sensitive", "scenes", "blur", "pet", "peak"):
        close(photo[name], want["photo"][name], 0.08, name)
    close(photo["aesthetic_attributes"], want["photo"]["aestheticAttributes"], 0.3, "aesthetic attributes")
    close(photo["rotation"], want["photo"]["rotation"], 0.08, "rotation")
    for name in ("aesthetic", "keeper", "cover"):
        assert abs(photo[name] - want["photo"][name]) < 0.08, name

    assert correlation(layout["attention"], want["layout"]["attention"]) > 0.95
    assert correlation([c.score for c in layout["crops"]], want["layout"]["crops"]) > 0.85
    close(layout["shot"], want["layout"]["shot"], 0.08, "shot")
    for got, ref, threshold, name in ((layout["people"], want["layout"]["people"], 0.25, "people"), (layout["pets"], want["layout"]["pets"], 0.15, "pets")):
        for r in ref:  # detections clear of the threshold must appear on both sides
            if r["confidence"] > threshold + 0.05:
                assert any(d.label == r["label"] and iou(d.box, r["box"]) > 0.6 for d in got), f"{name}: missing {r}"
        for d in got:
            if d.confidence > threshold + 0.05:
                assert any(r["label"] == d.label and iou(d.box, r["box"]) > 0.6 for r in ref), f"{name}: extra {d}"

    assert len(faces) == len(want["faces"])
    for ref in want["faces"]:
        got = max(faces, key=lambda f: iou(f["box"], ref["box"]))
        assert iou(got["box"], ref["box"]) > 0.7
        for key, wkey in (("eyes_open", "eyesOpen"), ("smile", "smile"), ("looking", "looking"), ("quality", "quality"), ("is_real", "isReal"), ("keepsake", "keepsake")):
            assert abs(got[key] - ref[wkey]) < 0.1, key
        close(got["expression"], ref["expression"], 0.1, "expression")
        assert abs(got["pose"].yaw - ref["pose"]["yaw"]) < 10 and abs(got["pose"].pitch - ref["pose"]["pitch"]) < 10
        assert len(got["landmarks"]) == 5

    assert abs(sharp["score"] - want["sharpness"]["score"]) < 0.05
    assert correlation(sharp["blur_map"].reshape(-1), want["sharpness"]["blurMap"]) > 0.95


def test_parts_limit_the_work(eye, beach):
    result = eye.analyze(beach, parts=["sharpness"])
    assert result.details["photo"] is None and result.details["layout"] is None and result.details["faces"] is None and result.details["sharpness"]
    assert result.kind is None and result.embedding is None and result.faces is None
    assert result.confidence("blurry") is None  # blurry needs the photo and faces too
    assert result.confidence("dog") is None
    with pytest.raises(ValueError):
        eye.analyze(beach, parts=["nope"])


@pytest.mark.parametrize("turn", [90, 180, 270])
def test_rotation_is_how_far_the_photo_is_turned_clockwise(eye, beach, turn):
    shown = Image.fromarray(np.rot90(np.asarray(beach), k=-turn // 90))
    reported = eye.analyze(shown, parts=["photo"]).rotation
    assert reported == turn
    corrected = np.rot90(np.asarray(shown), k=-(360 - reported) // 90)
    assert np.array_equal(corrected, np.asarray(beach))
