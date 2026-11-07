from __future__ import annotations

import numpy as np
import numpy.typing as npt

Samples = npt.NDArray[np.float32]


def read_filterbank(raw: bytes) -> npt.NDArray[np.float32]:
    """Parse mel_filters.f32: uint32 mels, uint32 bins, then mels * bins float32 (little-endian)."""
    mels, bins = np.frombuffer(raw, "<u4", 2)
    filters = np.frombuffer(raw, "<f4", int(mels) * int(bins), 8)
    if len(raw) != 8 + filters.nbytes:
        raise ValueError("mel filterbank is truncated")
    return filters.reshape(int(mels), int(bins))


def log_mel(samples: Samples, filters: npt.NDArray[np.float32], frontend: dict) -> npt.NDArray[np.float32]:
    """The (mels, frames) feature matrix for one window of audio.

    Short input is padded with silence and long input is cut. The spectrum is a Hann-windowed
    STFT centered on each frame (edges reflected), squared to power, mixed down by the mel
    filters and put on a log10 scale. Nothing is allowed to sit more than `floor_below_peak_db`
    decades under the loudest value, which makes the features insensitive to overall scaling.
    This runs in float32 on purpose: most power values are far below what float16 can hold.
    """
    n_fft, hop, frames = frontend["n_fft"], frontend["hop_length"], frontend["frames"]
    want = frames * hop
    signal = np.zeros(want, dtype=np.float32)
    signal[: min(len(samples), want)] = samples[:want]

    padded = np.pad(signal, n_fft // 2, mode="reflect")
    window = (0.5 - 0.5 * np.cos(2 * np.pi * np.arange(n_fft) / n_fft)).astype(np.float32)  # periodic Hann
    slices = np.lib.stride_tricks.sliding_window_view(padded, n_fft)[::hop][:frames]
    spectrum = np.fft.rfft(slices * window, axis=1)
    power = (spectrum.real**2 + spectrum.imag**2).astype(np.float32)

    log = np.log10(np.maximum(power @ filters.T, np.float32(frontend["clamp_min"]))).T
    floor = log.max() - frontend["floor_below_peak_db"]
    affine = frontend["affine"]
    return ((np.maximum(log, floor) + affine["add"]) / affine["divide"]).astype(np.float32)


def window_offsets(samples: Samples, *, count: int, window: int, hop: int, sample_rate: int = 16_000) -> list[int]:
    """Start offsets of the `count` most speech-like windows of a long recording.

    A recording is rarely speech from end to end: there is a jingle at the start, music under
    the host, or a long silence. So candidate windows (starting every third of a window) are
    ranked by how much of their loudness varies at syllable rate. Speech rises and falls three
    to six times a second with gaps between words; music sustains and silence does not vary.
    Not by loudness, because an intro is mixed louder than the voice that follows it.
    """
    if len(samples) <= window:
        return [0]
    step = max(window // 3, 1)
    scored = modulation_scores(samples, hop=hop, window=window, step=step, sample_rate=sample_rate)
    best = sorted(scored, key=lambda item: -item[1])[: max(count, 1)]
    return sorted(offset for offset, _ in best)


def modulation_scores(
    samples: Samples, *, hop: int, window: int, step: int, sample_rate: int = 16_000
) -> list[tuple[int, float]]:
    """Per candidate window: the share of its loudness variation that happens at syllable rate.

    The loudness envelope is band-passed once for the whole file with two one-pole low-pass
    filters (8 Hz minus 2 Hz), and each window's score is read from running sums.
    """
    frames = len(samples) // hop
    if frames <= 8:
        return [(0, 0.0)]

    # RMS per frame, from every fourth sample: this only ranks windows against each other
    x = samples[: frames * hop].astype(np.float64).reshape(frames, hop)[:, ::4]
    envelope = np.sqrt((x * x).sum(axis=1) / (hop // 4))

    rate = sample_rate / hop
    fast, slow = (1 - np.exp(-2 * np.pi * hz / rate) for hz in (8.0, 2.0))
    low_fast = low_slow = 0.0
    band = np.empty(frames)
    rest = np.empty(frames)
    for i, value in enumerate(envelope):
        low_fast += fast * (value - low_fast)
        low_slow += slow * (value - low_slow)
        band[i] = (low_fast - low_slow) ** 2
        rest[i] = (value - low_slow) ** 2
    zero = np.zeros(1)
    band_sum, rest_sum, loud_sum = (np.concatenate([zero, np.cumsum(a)]) for a in (band, rest, envelope**2))

    window_frames = max(window // hop, 1)
    raw: list[tuple[int, float, float]] = []
    for offset in range(0, max(len(samples) - window, 0) + 1, step):
        start = min(offset // hop, frames)
        end = min(start + window_frames, frames)
        if end <= start:
            continue
        total = rest_sum[end] - rest_sum[start]
        ratio = (band_sum[end] - band_sum[start]) / total if total > 0 else 0.0
        raw.append((offset, float(ratio), float(loud_sum[end] - loud_sum[start])))
    if not raw:
        return [(0, 0.0)]

    # A ratio doesn't know how loud its input was, so a noise floor can score like speech.
    # Windows with under a fiftieth of the loudest window's energy are excluded, not ranked.
    peak = max(loud for _, _, loud in raw)
    return [(offset, ratio if loud >= 0.02 * peak else 0.0) for offset, ratio, loud in raw]
