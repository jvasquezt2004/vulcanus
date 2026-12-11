from typing import Literal, get_args

from pydantic import BaseModel, Field

Mode = Literal["both", "dynamic", "proxy"]
MODES = get_args(Mode)


class Settings(BaseModel):
    """What the command line decides."""

    mode: Mode = "both"
    top_k: int = Field(5, ge=1, le=10)
    max_loaded: int = Field(12, ge=1)
    use_embeddings: bool = True

