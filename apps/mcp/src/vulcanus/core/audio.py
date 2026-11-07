from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import numpy as np
import numpy.typing as npt
import soundfile as sf
import soxr

Samples = npt.NDArray[np.float32]

AudioInput = str | Path | npt.NDArray[np.floating]

# libsndfile decodes the whole file at its own rate and channel count. Above this size (about 50 minutes of stereo 44.1 kHz)
# ffmpeg does it instead, straight to mono at the model's rate, so the original is never held in memory.
MAX_DIRECT_BYTES = 1_000_000_000


def load_audio(audio: AudioInput, sample_rate: int, *, source_rate: int | None = None) -> Samples:
    """Return mono float32 samples at `sample_rate`.

    `audio` is a file path or an array shaped (n,) or (n, channels); arrays need `source_rate`.
    Files in WAV, FLAC, OGG, Opus, MP3 and the other formats libsndfile reads are decoded directly. Anything
    else (M4A, AAC, WebM, the audio of an MP4...) is decoded by `ffmpeg` when it is installed.
    """
    if isinstance(audio, (str, Path)):
        path = Path(audio)
        if not path.is_file():
            raise FileNotFoundError(f"no audio file at {path}")
        try:
            info = sf.info(str(path))
            if info.frames * info.channels * 4 > MAX_DIRECT_BYTES and shutil.which("ffmpeg"):
                return _decode_with_ffmpeg(path, sample_rate)
            data, source_rate = sf.read(str(path), dtype="float32", always_2d=True)
        except sf.LibsndfileError:
            return _decode_with_ffmpeg(path, sample_rate)
    else:
        if source_rate is None:
            raise ValueError("source_rate is required when passing raw samples")
        data = np.asarray(audio, dtype=np.float32)
        data = data[:, None] if data.ndim == 1 else data
    mono = data.mean(axis=1)
    if source_rate != sample_rate:
        mono = soxr.resample(mono, source_rate, sample_rate)
    return np.ascontiguousarray(mono, dtype=np.float32)


def _decode_with_ffmpeg(path: Path, sample_rate: int) -> Samples:
    """Decode any audio or video file to mono float32 at `sample_rate` with ffmpeg (raw 16-bit samples on a pipe)."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise ValueError(
            f"can't read {path.name}: it isn't WAV, FLAC, OGG, Opus or MP3, and ffmpeg (needed for M4A, AAC, WebM, MP4 and others) is not installed"
        )
    command = [ffmpeg, "-nostdin", "-loglevel", "error", "-i", str(path), "-vn", "-f", "s16le", "-ac", "1", "-ar", str(sample_rate), "pipe:1"]
    result = subprocess.run(command, capture_output=True)
    if result.returncode != 0 or not result.stdout:
        reason = result.stderr.decode(errors="replace").strip().splitlines()[-1:] or ["no audio found"]
        raise ValueError(f"can't read {path.name}: ffmpeg says {reason[0]}")
    samples = np.frombuffer(result.stdout, dtype=np.int16).astype(np.float32)
    samples /= np.float32(32768)  # in place: a long recording is not copied again
    return samples


def chunk_audio(samples: Samples, sample_rate: int, max_seconds: float, search_seconds: float = 5.0) -> list[tuple[int, int]]:
    """Split into windows of at most `max_seconds`, cutting at the quietest spot.

    Each cut is placed at the lowest-energy 20 ms frame within the last
    `search_seconds` of the window, so words are less likely to be sliced.
    """
    max_len = int(max_seconds * sample_rate)
    hop = int(0.02 * sample_rate)
    spans: list[tuple[int, int]] = []
    start = 0
    while len(samples) - start > max_len:
        lo = start + max_len - int(search_seconds * sample_rate)
        frames = samples[lo : start + max_len]
        frames = frames[: len(frames) // hop * hop].reshape(-1, hop)
        # smooth over 5 frames (~100 ms) so a brief dip between words doesn't beat a real pause
        energy = np.convolve(np.square(frames).sum(axis=1), np.ones(5) / 5, mode="same")
        cut = lo + int(np.argmin(energy)) * hop + hop // 2
        spans.append((start, cut))
        start = cut
    spans.append((start, len(samples)))
    return spans
