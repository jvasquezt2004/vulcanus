from __future__ import annotations

from typing import Collection

import numpy as np
from PIL import Image

from vulcanus.core.image import ImageInput, load_image
from vulcanus_redact.model import Model
from vulcanus_redact.runtime import LiteRtSignatures
from vulcanus.models.eye import decode, preprocess
from vulcanus.models.eye.decode import named, sigmoid, softmax
from vulcanus.models.eye.results import Analysis, Box, Crop, Detection, DuplicateRule, Face, Point, Pose, Scores
from vulcanus.models.eye.tagspec import FaceInput, TagSpec

PARTS = ("photo", "layout", "faces", "sharpness")
PHOTO_OUTPUTS = ["embedding", "type", "reject", "sensitive", "scenes", "rotation", "aesthetic", "keeper", "cover", "focus", "pet_attrs", "peak_logits"]
LAYOUT_OUTPUTS = ["subject", "pet_heatmap", "pet_size", "pet_offset", "person_heatmap", "person_size", "person_offset", "shot_logits", "crop_scores"]
FACE_OUTPUTS = ["is_face", "is_real", "eyes_open", "blink", "smile", "mouth", "expression", "looking", "occlusion", "sharp", "lighting", "keepsake", "pose", "quality"]


class Eye(Model):
    """Photo understanding: what a photo is, what is in it, how it came out, who is in it, and where to crop.

    One 66 MB model file holds eight functions that share their weights, and a photo is sent through the ones
    asked for (`parts`):

        photo      centre crop (384 px)    -> embedding, type, 558 scenes, reject reasons, sensitive content,
                                              rotation, aesthetic/keeper/cover scores, blur/bokeh, peak moment
        layout     whole frame (384 px)    -> people and pet boxes, shot type, scores for 1,296 candidate crops
        faces      letterboxed (768 px)    -> face boxes and landmarks, then each face (128 px crop) is read for
                                              eyes open, smile, gaze, expression, pose, quality...
        sharpness  greyscale, closest of four shapes -> a sharpness score and a blur map

    The raw outputs are then calibrated into tag confidences by rules in `eye_meta.json`, where 0.5 is the
    recommended cutoff for every tag and 0.9 a strict one.
    """

    repo_id = "desert-ant-labs/eye"
    patterns = ("eye.tflite", "eye_meta.json")

    def setup(self) -> None:
        self.meta = self.assets.json("eye_meta.json")
        self.labels = self.meta["labels"]
        self.tags = TagSpec(self.meta["tags"])
        self.crop_candidates = [Box(x0=b[0], y0=b[1], x1=b[2], y1=b[3]) for b in self.meta["crop_candidates"]]
        self.model = LiteRtSignatures(self.assets.path("eye.tflite"), num_threads=self.num_threads)
        self.revision = self.assets.revision[:12]

    def analyze(self, image: ImageInput, *, parts: Collection[str] = PARTS, max_faces: int = 20) -> Analysis:
        """Analyze one photo. `parts` picks what to compute (each is one or more model runs, so leave out what
        you don't need); tags that need a part you left out are absent."""
        unknown = set(parts) - set(PARTS)
        if unknown:
            raise ValueError(f"unknown parts {sorted(unknown)}; choose from {list(PARTS)}")
        rgb = load_image(image)
        photo = self._photo(rgb) if {"photo", "layout"} & set(parts) else None
        layout = self._layout(rgb, photo["scenes"]) if "layout" in parts and photo else None
        faces = self._faces(rgb, max_faces) if "faces" in parts else None
        sharpness = self._sharpness(rgb) if "sharpness" in parts else None
        return self._assemble(rgb.width, rgb.height, photo if "photo" in parts else None, layout, faces, sharpness)

    # --- the four parts -----------------------------------------------------------------------------------------

    def _run(self, function: str, image: Image.Image, outputs: list[str] | None = None) -> dict[str, np.ndarray]:
        out = self.model(function, {"image": preprocess.tensor(image)}, outputs)
        for name, value in out.items():
            if not np.isfinite(value).all():
                raise RuntimeError(f"{function} returned non-finite values in {name}")
        return out

    def _photo(self, rgb: Image.Image) -> dict:
        L = self.labels
        o = self._run("photo_peak", preprocess.centre_crop(rgb), PHOTO_OUTPUTS)
        flat = {k: v.reshape(-1) for k, v in o.items()}
        aesthetic, focus = flat["aesthetic"], flat["focus"]
        return {
            "embedding": flat["embedding"].tolist(),
            "type": named(L["type"], flat["type"]),
            "reject": named(L["reject"], flat["reject"]),
            "sensitive": named(L["sensitive"], flat["sensitive"]),
            "scenes": named(L["scenes"], flat["scenes"]),
            "rotation": named([str(r) for r in L["rotation"]], flat["rotation"]),
            "aesthetic": float(aesthetic[0]),
            "aesthetic_attributes": named(L["aesthetic"][1:], aesthetic[1:]),
            "keeper": float(flat["keeper"][0]),
            "cover": float(flat["cover"][0]),
            "blur": named(L["focus"][:3], softmax(focus[:3])),
            "bokeh": float(focus[3]),
            "pet": named(L["pet_attrs"], sigmoid(flat["pet_attrs"])),
            "peak": named(L["peak_logits"], sigmoid(flat["peak_logits"])),
            # the raw arrays the tag rules read
            "raw": {k: flat[k].tolist() for k in ("type", "reject", "sensitive", "scenes", "rotation", "focus", "peak_logits")},
        }

    def _layout(self, rgb: Image.Image, scenes: dict[str, float]) -> dict:
        L = self.labels
        o = self._run("spatial", preprocess.squash(rgb), LAYOUT_OUTPUTS)

        def detections(head: str, labels: list[str], rule: dict, gates: list[float] | None = None) -> list[Detection]:
            heat, size, offset = (o[f"{head}_{part}"][0] for part in ("heatmap", "size", "offset"))
            candidates = decode.boxes(heat, size, offset)
            for c in candidates:
                c.confidence *= gates[c.label] if gates else 1.0
            kept = decode.nms(candidates, rule["nms_iou"], rule.get("nms_contain"))
            return [Detection(label=labels[c.label], confidence=c.confidence, box=Box(x0=c.x0, y0=c.y0, x1=c.x1, y1=c.y1)) for c in kept if c.confidence >= rule["threshold"]]

        # pet confidences are gated by P(scene is cat / dog) ** power, as the box head was tuned with
        power = self.meta["detection_postprocess"]["pet"].get("scene_gate_power") or 1
        gates = [scenes.get(name.capitalize(), 1.0) ** power if name.capitalize() in scenes else 1.0 for name in L["pets"]]
        scores = o["crop_scores"].reshape(-1)
        return {
            "people": detections("person", ["person"], self.meta["detection_postprocess"]["person"]),
            "pets": detections("pet", L["pets"], self.meta["detection_postprocess"]["pet"], gates),
            "shot": named(L["shot"], softmax(o["shot_logits"].reshape(-1))),
            "attention": np.asarray(softmax(o["subject"].reshape(-1)), np.float32),
            "crops": [Crop(box=box, score=float(score)) for box, score in zip(self.crop_candidates, scores)],
        }

    def _faces(self, rgb: Image.Image, limit: int) -> list[dict]:
        L = self.labels
        frame, scale = preprocess.letterbox(rgb)
        o = self._run("faces_detect", frame, ["heatmap", "size", "offset", "landmarks"])
        found = decode.faces(o["heatmap"][0], o["size"][0], o["offset"][0], o["landmarks"][0])
        W, H = rgb.size
        out = []
        for d in [c for c in decode.nms(found, 0.4) if c.confidence >= 0.3][:limit]:
            box = (d.x0 / scale, d.y0 / scale, d.x1 / scale, d.y1 / scale)
            r = {k: v.reshape(-1) for k, v in self._run("faces_analyze", preprocess.face_crop(rgb, box), FACE_OUTPUTS).items()}
            if (is_face := float(sigmoid(r["is_face"][0]))) < 0.5:
                continue
            out.append(
                {
                    "box": Box(x0=box[0] / W, y0=box[1] / H, x1=box[2] / W, y1=box[3] / H),
                    "confidence": d.confidence,
                    "landmarks": [Point(x=px / scale / W, y=py / scale / H) for px, py in d.landmarks],
                    "is_face": is_face,
                    "is_real": float(sigmoid(r["is_real"][0])),
                    "eyes_open": float(sigmoid(r["eyes_open"][0])),
                    "blink": named(L["face_blink"], np.clip(r["blink"], 0, 1)),
                    "smile": float(sigmoid(r["smile"][0])),
                    "mouth": named(L["face_mouth"], softmax(r["mouth"])),
                    "expression": named(L["face_expression"], softmax(r["expression"])),
                    "looking": float(sigmoid(r["looking"][0])),
                    "occlusion": named(L["face_occlusion"], sigmoid(r["occlusion"])),
                    "sharp": float(sigmoid(r["sharp"][0])),
                    "lighting": named(L["face_lighting"], softmax(r["lighting"])),
                    "keepsake": float(sigmoid(r["keepsake"][0])),
                    "pose": Pose(yaw=float(r["pose"][0]) * 45, pitch=float(r["pose"][1]) * 45, roll=float(r["pose"][2]) * 45),
                    "quality": float(sigmoid(r["quality"][0])),
                }
            )
        return out

    def _sharpness(self, rgb: Image.Image) -> dict:
        gray, function = preprocess.sharp(rgb)
        o = self._run(function, gray, ["sharpness", "blur_map"])
        return {"score": float(o["sharpness"].reshape(-1)[0]), "blur_map": o["blur_map"].reshape(o["blur_map"].shape[-2:])}

    # --- putting it together -------------------------------------------------------------------------------------

    def _assemble(self, width: int, height: int, photo: dict | None, layout: dict | None, faces: list[dict] | None, sharpness: dict | None) -> Analysis:
        inputs = None
        if faces is not None:
            inputs = [
                FaceInput(f["box"], f["confidence"], f["is_real"], {"eyes_open": f["eyes_open"], "smile": f["smile"], "looking": f["looking"], "quality": f["quality"]}
                          | {f"expression.{k}": v for k, v in f["expression"].items()})  # fmt: skip
                for f in faces
            ]
        tags, face_tags = self.tags.evaluate(photo["raw"] if photo else None, sharpness["score"] if sharpness else None, inputs, width, height)

        scores = kind = rotation = None
        if photo:
            s = self.tags.scores
            if all(k in s for k in ("aesthetic", "keeper", "cover")):
                scores = Scores(**{k: self.tags.percentile(photo[k], s[k]) for k in ("aesthetic", "keeper", "cover")})
            kind = max(photo["type"], key=photo["type"].get)  # type: ignore[arg-type]
            raw_rotation = photo["raw"]["rotation"]
            if tags.get("rotated", 0.0) >= 0.5 and len(raw_rotation) == 4:
                rotation = (1 + int(np.argmax(raw_rotation[1:]))) * 90

        face_list = None
        if faces is not None:
            face_list = [
                Face(box=f["box"], detection_confidence=f["confidence"], landmarks=f["landmarks"], pose=f["pose"], quality=f["quality"],
                     confidences=(face_tags or [{}] * len(faces))[n])  # fmt: skip
                for n, f in enumerate(faces)
            ]
        crops = sorted(layout["crops"], key=lambda c: -c.score)[:100] if layout else None
        return Analysis(
            model=f"{self.repo_id.split('/')[-1]}@{self.revision}",
            width=width,
            height=height,
            confidences=tags,
            kind=kind,
            scores=scores,
            rotation=rotation,
            embedding=photo["embedding"] if photo else None,
            people=layout["people"] if layout else None,
            pets=layout["pets"] if layout else None,
            faces=face_list,
            crops=crops,
            duplicates=DuplicateRule(**self.tags.duplicates) if self.tags.duplicates else None,
            details={"photo": photo, "layout": layout, "faces": faces, "sharpness": sharpness},
        )
