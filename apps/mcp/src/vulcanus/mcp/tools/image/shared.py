from functools import cache
from pathlib import Path
from typing import Annotated

from pydantic import AfterValidator

from vulcanus.models.eye.main import Eye


def _absolute(path: Path) -> Path:
    if not path.is_absolute():
        raise ValueError("path must be absolute")
    return path


AbsolutePath = Annotated[Path, AfterValidator(_absolute)]


@cache
def eye() -> Eye:
    return Eye.load()
