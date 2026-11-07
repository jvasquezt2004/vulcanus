from dataclasses import dataclass
from pathlib import Path
import json
import re
import shutil
import subprocess

from vulcanus.models.voz.results import Word


@dataclass(frozen=True)
class Sentence:
    text: str
    start: float
    end: float


_ABBREVIATIONS = {"mr.", "mrs.", "ms.", "dr.", "prof.", "sr.", "jr.", "st.", "vs.", "etc.", "e.g.", "i.e."}


def sentences_from_words(words: list[Word]) -> list[Sentence]:
    sentences = []
    current: list[Word] = []
    for word in words:
        if current and (word.start - current[-1].end > 1.0 or len(current) >= 30 or word.end - current[0].start > 15.0):
            sentences.append(Sentence(" ".join(w.text for w in current), current[0].start, current[-1].end))
            current = []
        current.append(word)
        token = word.text.rstrip('"\'”’)]}')
        if re.search(r'[.!?。！？؟…]$', token) and token.lower() not in _ABBREVIATIONS and not re.fullmatch(r'(?:[A-Za-z]\.)+', token):
            sentences.append(Sentence(" ".join(w.text for w in current), current[0].start, current[-1].end))
            current = []
    if current:
        sentences.append(Sentence(" ".join(w.text for w in current), current[0].start, current[-1].end))
    return sentences


def clip_times(clips, sentences: list[Sentence], duration: float, padding: float) -> list[tuple[float, float]]:
    content = [(sentences[min(c.sentence_ids)].start, sentences[max(c.sentence_ids)].end) for c in clips]
    ordered = sorted(range(len(content)), key=lambda i: content[i][0])
    bounds = [[max(0.0, start - padding), min(duration, end + padding)] for start, end in content]
    for left, right in zip(ordered, ordered[1:]):
        if content[left][1] > content[right][0]:
            raise ValueError("Selected clips have overlapping speech timestamps")
        if bounds[left][1] > bounds[right][0]:
            midpoint = (content[left][1] + content[right][0]) / 2
            bounds[left][1] = midpoint
            bounds[right][0] = midpoint
    if any(start >= end for start, end in bounds):
        raise ValueError("Selected clip has invalid timestamps outside the media duration")
    return [(start, end) for start, end in bounds]


def executable(name: str) -> str:
    path = shutil.which(name)
    if path is None:
        raise RuntimeError(f"{name} is required to create clips; install ffmpeg and ffprobe and make them available on PATH")
    return path


def probe(path: Path) -> tuple[float | None, bool]:
    result = subprocess.run([executable("ffprobe"), "-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", str(path)], capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(f"ffprobe failed for {path}: {result.stderr[-2000:]}")
    try:
        data = json.loads(result.stdout)
        duration = float(data.get("format", {}).get("duration", 0)) or None
        return duration, any(s.get("codec_type") == "video" for s in data["streams"])
    except (ValueError, KeyError, TypeError) as exc:
        raise RuntimeError(f"ffprobe returned invalid media information for {path}") from exc
