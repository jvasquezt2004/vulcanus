from __future__ import annotations

from typing import Literal

import numpy as np

from vulcanus.core.image import ImageInput, load_image
from vulcanus_redact.model import Model
from vulcanus.models.moderator.preprocess import Quality, crops
from vulcanus.models.moderator.results import Moderation, Regions

Policy = Literal["standard", "allow_topless"]


class Moderator(Model):
    """NSFW image detection: a score from 0 to 1 for nudity or sexual content.

    Tuned to pass swimwear and lingerie while flagging nude and sexual content.

        image -> crops -> graph (one call per crop) -> per-region max over crops -> score

    The graph takes raw 0-255 pixels, [1, 384, 384, 3], and returns five region scores:
    nipples, genitals, buttocks, nude, sex act.
    """

    repo_id = "desert-ant-labs/moderator"
    patterns = ("moderator.tflite",)

    def setup(self) -> None:
        self.runner = self.graph("moderator.tflite")

    def analyze(
        self,
        image: ImageInput,
        *,
        threshold: float = 0.5,
        policy: Policy = "standard",
        quality: Quality = "accurate",
    ) -> Moderation:
        """Score one image. `quality` trades speed for recall: fast (1 crop), balanced (4), accurate (8).

        `policy="allow_topless"` stops a bare chest alone from flagging; exposed genitals or
        buttocks, full nudity and sexual activity still do.
        """
        scores = np.stack([self._score(crop) for crop in crops(load_image(image), quality)])
        peak = scores.max(axis=0)
        regions = Regions(nipples=peak[0], genitals=peak[1], buttocks=peak[2], nude=peak[3], sex_act=peak[4])
        heads = peak if policy == "standard" else peak[1:]
        score = float(heads.max())
        return Moderation(score=score, nsfw=score >= threshold, regions=regions)

    def _score(self, crop: np.ndarray) -> np.ndarray:
        out = self.runner({self.runner.input_names[0]: crop[None]})
        return out[self.runner.output_names[0]][0]
