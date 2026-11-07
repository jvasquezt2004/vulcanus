from typing import Literal

from pydantic import BaseModel, Field

from vulcanus.mcp.local import Tool
from vulcanus.mcp.tools.image.shared import AbsolutePath
from vulcanus.models.moderator.main import Moderator
from vulcanus.models.moderator.results import Regions


class CheckImageSafetyArgs(BaseModel):
    image_file: AbsolutePath = Field(description="Absolute path to the input image.")
    threshold: float = Field(0.5, ge=0, le=1, description="Decision score threshold from 0 to 1, inclusive.")
    policy: Literal["standard", "allow_topless"] = Field("standard", description="standard considers all regions; allow_topless excludes nipples alone while still considering genitals, buttocks, nudity and sex acts.")
    quality: Literal["fast", "balanced", "accurate"] = Field("accurate", description="Crop count and cost: fast uses 1, balanced 4, accurate 8; more crops cost more and may miss less.")


class CheckImageSafetyResult(BaseModel):
    score: float = Field(description="Highest relevant region decision score from 0 to 1, not a calibrated probability.")
    nsfw: bool = Field(description="Whether the score meets or exceeds the threshold.")
    regions: Regions = Field(description="Five region scores from 0 to 1: nipples, genitals, buttocks, nude, sex_act; not calibrated probabilities.")


class CheckImageSafety(Tool[CheckImageSafetyArgs, CheckImageSafetyResult]):
    name = "check_image_safety"
    description = "Score nudity and sexual content for review or blurring, not a final verdict; scores are not calibrated probabilities. For broader sensitive tags such as weapons use analyze_photo."

    def setup(self) -> None:
        self.moderator = Moderator.load()

    def run(self, args: CheckImageSafetyArgs) -> CheckImageSafetyResult:
        result = self.moderator.analyze(args.image_file, threshold=args.threshold, policy=args.policy, quality=args.quality)
        return CheckImageSafetyResult(**result.model_dump())
