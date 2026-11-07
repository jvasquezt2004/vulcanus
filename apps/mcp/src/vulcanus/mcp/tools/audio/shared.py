from functools import cache, lru_cache
from pathlib import Path

from vulcanus.mcp.local import report_progress
from vulcanus.models.voz.main import Voz
from vulcanus.models.voz.results import Transcript


@cache
def voz() -> Voz:
    return Voz.load()  # one model for every audio tool: it is the heaviest thing in memory


def _report(done: float, total: float) -> None:
    report_progress(done, total, f"Transcribed {done / 60:.1f} of {total / 60:.1f} min")


@lru_cache(maxsize=4)
def _transcribe(path: str, mtime_ns: int, size: int) -> Transcript:
    return voz().transcribe(path, progress=_report)  # mtime and size are in the key: an edited file is transcribed again


def transcribe(audio_file: Path) -> Transcript:
    """Transcribe once per file: asking for the text and then for the word times does not run the model twice."""
    stat = audio_file.stat()
    return _transcribe(str(audio_file.resolve()), stat.st_mtime_ns, stat.st_size)
