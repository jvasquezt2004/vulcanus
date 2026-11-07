import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from vulcanus.core.audio import chunk_audio, load_audio

SR = 16_000


def test_short_audio_is_one_span():
    assert chunk_audio(np.zeros(SR * 5, dtype=np.float32), SR, 30.0) == [(0, SR * 5)]


def test_cut_lands_in_the_quiet_gap_and_spans_tile_the_audio():
    x = np.ones(SR * 40, dtype=np.float32)
    x[int(26.0 * SR) : int(26.5 * SR)] = 0.0
    spans = chunk_audio(x, SR, 30.0)
    assert len(spans) == 2
    assert spans[0][0] == 0 and spans[0][1] == spans[1][0] and spans[1][1] == len(x)
    assert 26.0 * SR <= spans[0][1] <= 26.5 * SR
    assert all(b - a <= 30 * SR for a, b in spans)


def test_load_audio_downmixes_and_resamples():
    stereo = np.stack([np.ones(48_000), -np.ones(48_000)], axis=1)
    out = load_audio(stereo, SR, source_rate=48_000)
    assert out.dtype == np.float32 and out.ndim == 1
    assert abs(len(out) - SR) <= 1
    assert np.allclose(out, 0.0, atol=1e-3)


def test_raw_samples_need_a_source_rate():
    try:
        load_audio(np.zeros(10), SR)
    except ValueError:
        return
    raise AssertionError("expected ValueError")


# --- files ---------------------------------------------------------------------------------------------------------

needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is not installed")


def tone_file(tmp_path: Path, name: str) -> Path:
    """One second of a 440 Hz tone, written by ffmpeg in the format the extension names."""
    target = tmp_path / name
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-ar", "48000", str(target)], check=True)
    return target


def test_a_missing_file_is_a_clear_error(tmp_path):
    with pytest.raises(FileNotFoundError, match="nope.wav"):
        load_audio(tmp_path / "nope.wav", SR)


def test_a_wav_is_decoded_directly_and_resampled(tmp_path):
    path = tmp_path / "tone.wav"
    sf.write(path, np.sin(np.arange(44_100) * 2 * np.pi * 440 / 44_100).astype(np.float32), 44_100)
    out = load_audio(path, SR)
    assert out.dtype == np.float32 and abs(len(out) - SR) <= 1 and out.max() > 0.9


@needs_ffmpeg
@pytest.mark.parametrize("name", ["tone.m4a", "tone.aac", "tone.webm", "tone.mp3", "tone.ogg", "tone.opus"])
def test_common_formats_load_as_mono_at_the_requested_rate(tmp_path, name):
    out = load_audio(tone_file(tmp_path, name), SR)
    assert out.dtype == np.float32 and out.ndim == 1
    assert abs(len(out) - SR) < 0.1 * SR and out.max() > 0.05  # about a second of audible tone


@needs_ffmpeg
def test_the_audio_of_a_video_is_extracted(tmp_path):
    video = tmp_path / "clip.mp4"
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=64x64:d=1", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
         "-shortest", "-c:v", "libx264", "-c:a", "aac", str(video)],
        check=True,
    )  # fmt: skip
    assert load_audio(video, SR).max() > 0.05


@needs_ffmpeg
def test_a_file_that_is_not_audio_is_a_clear_error(tmp_path):
    junk = tmp_path / "notes.m4a"
    junk.write_text("this is not audio")
    with pytest.raises(ValueError, match="notes.m4a"):
        load_audio(junk, SR)


def test_without_ffmpeg_the_error_says_what_to_install(tmp_path, monkeypatch):
    monkeypatch.setattr(shutil, "which", lambda name: None)
    junk = tmp_path / "voice.m4a"
    junk.write_bytes(b"\x00\x00\x00\x18ftypM4A ")
    with pytest.raises(ValueError, match="ffmpeg"):
        load_audio(junk, SR)
