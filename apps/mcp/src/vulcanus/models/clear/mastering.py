"""Loudness mastering at 48 kHz: ITU-R BS.1770-4 integrated loudness, a gain to the target, a look-ahead limiter.

Ports of the Clear SDK's mastering stage, written to run on hours of audio without a scientific-computing
dependency: the K-weighting filter is an FFT convolution and the limiter only loops over the stretches that
actually reach the ceiling.
"""

from __future__ import annotations

import numpy as np
import numpy.typing as npt

from vulcanus.models.clear.dsp import SAMPLE_RATE

Samples = npt.NDArray[np.float32]

# BS.1770-4 K-weighting at 48 kHz: a high shelf, then a high-pass.
_SHELF_B, _SHELF_A = (1.53512485958697, -2.69169618940638, 1.19839281085285), (-1.69065929318241, 0.73248077421585)
_HIGHPASS_B, _HIGHPASS_A = (1.0, -2.0, 1.0), (-1.99004745483398, 0.99007225036621)
_IMPULSE_LENGTH = 8192  # the slowest pole is at 0.995, so the response has decayed below 1e-17 by then
_SUBBLOCK = SAMPLE_RATE // 10  # loudness blocks are 400 ms every 100 ms: four sub-blocks each
_CHUNK = _SUBBLOCK * 200

LOOKAHEAD_SECONDS = 0.005
RELEASE_SECONDS = 0.050


def _biquad(x: npt.NDArray[np.float64], b: tuple[float, ...], a: tuple[float, ...]) -> npt.NDArray[np.float64]:
    y = np.empty_like(x)
    x1 = x2 = y1 = y2 = 0.0
    for i, xn in enumerate(x.tolist()):
        yn = b[0] * xn + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2
        x2, x1, y2, y1 = x1, xn, y1, yn
        y[i] = yn
    return y


def _k_weighting_response() -> npt.NDArray[np.float64]:
    impulse = np.zeros(_IMPULSE_LENGTH)
    impulse[0] = 1.0
    return _biquad(_biquad(impulse, _SHELF_B, _SHELF_A), _HIGHPASS_B, _HIGHPASS_A)


_RESPONSE = _k_weighting_response()


def _k_weighted(x: Samples):
    """Yield the K-weighted signal in consecutive pieces of `_CHUNK` samples (the last one may be shorter)."""
    size = 1 << (_CHUNK + _IMPULSE_LENGTH - 1).bit_length()
    response = np.fft.rfft(_RESPONSE, size)
    carry = np.zeros(_IMPULSE_LENGTH - 1)
    for start in range(0, len(x), _CHUNK):
        piece = x[start : start + _CHUNK]
        filtered = np.fft.irfft(np.fft.rfft(piece, size) * response, size)[: len(piece) + _IMPULSE_LENGTH - 1]
        filtered[: len(carry)] += carry
        carry = filtered[len(piece) :]
        yield filtered[: len(piece)]


def integrated_lufs(x: Samples) -> float | None:
    """Gated integrated loudness of a mono 48 kHz signal, or None for silence or less than 400 ms of sound."""
    energies = []  # sum of squares of each 100 ms sub-block
    for piece in _k_weighted(x):
        whole = len(piece) // _SUBBLOCK * _SUBBLOCK
        energies.extend(np.square(piece[:whole]).reshape(-1, _SUBBLOCK).sum(axis=1))
    if len(energies) < 4:
        return None
    energy = np.asarray(energies)
    mean_square = (energy[:-3] + energy[1:-2] + energy[2:-1] + energy[3:]) / (4 * _SUBBLOCK)
    loudness = -0.691 + 10 * np.log10(mean_square + 1e-12)

    def gated(threshold: float) -> float | None:
        kept = mean_square[loudness > threshold]
        return -0.691 + 10 * np.log10(kept.mean() + 1e-12) if len(kept) else None

    absolute = gated(-70.0)
    if absolute is None:
        return None
    return gated(absolute - 10.0) or absolute


def true_peak_dbfs(x: Samples) -> float:
    """Peak in dBFS with 4x linear interpolation between samples, or -inf for digital silence."""
    peak, previous = 0.0, np.float32(0.0)
    for start in range(0, len(x), _CHUNK):  # in pieces: each phase of the interpolation is a temporary the size of its piece
        piece = x[start : start + _CHUNK]
        before = np.concatenate([[previous], piece[:-1]])
        peak = max(peak, float(np.abs(piece).max()), *(float(np.abs(w * before + (1 - w) * piece).max()) for w in (0.75, 0.5, 0.25)))
        previous = piece[-1]
    return 20 * np.log10(peak) if peak > 0 else float("-inf")


def limit(x: Samples, ceiling_dbtp: float, sample_rate: int = SAMPLE_RATE) -> Samples:
    """Look-ahead limiter: gain drops instantly, early enough to be at its target when a peak arrives, then recovers.

    The gain at sample i is held under `ceiling / max(|x[i .. i + lookahead]|)` and relaxes to 1 exponentially.
    Only stretches near a sample above the ceiling can change anything, so only those are walked.
    """
    ceiling = 10 ** (ceiling_dbtp / 20)
    lookahead = max(0, int(LOOKAHEAD_SECONDS * sample_rate))
    release = float(np.exp(-1.0 / (sample_rate * RELEASE_SECONDS)))
    tail = int(20 * sample_rate * RELEASE_SECONDS)  # after this long the gain is within 2e-9 of 1
    peaks = np.concatenate([start + np.flatnonzero(np.abs(x[start : start + _CHUNK]) > ceiling) for start in range(0, len(x), _CHUNK)] or [[]]).astype(np.int64)
    if not len(peaks):
        return x
    out = x.copy()
    # Peaks closer than `lookahead + tail` share one stretch; otherwise the gain has fully recovered in between.
    breaks = np.flatnonzero(np.diff(peaks) > lookahead + tail) + 1
    for cluster in np.split(peaks, breaks):
        first, last = max(0, int(cluster[0]) - lookahead), int(cluster[-1])
        # The loudest sample in [i, i + lookahead] for each i; past the end of the signal there is only silence.
        ahead = np.zeros(last - first + 1 + lookahead, dtype=x.dtype)
        upcoming = np.abs(x[first : last + lookahead + 1])
        ahead[: len(upcoming)] = upcoming
        loudest = np.lib.stride_tricks.sliding_window_view(ahead, lookahead + 1).max(axis=1)
        gain, gains = 1.0, []
        for loudest_ahead in loudest.tolist():
            if loudest_ahead > ceiling:
                gain = min(gain, ceiling / loudest_ahead)
            gains.append(gain)
            gain = 1 - (1 - gain) * release
        out[first : last + 1] = x[first : last + 1] * np.asarray(gains, dtype=np.float32)
        end = min(len(x), last + 1 + tail)
        recovery = 1 - (1 - gain) * release ** np.arange(end - last - 1)
        out[last + 1 : end] = x[last + 1 : end] * recovery.astype(np.float32)
    return out


def master(x: Samples, *, target_lufs: float, max_gain_db: float, ceiling_dbtp: float) -> tuple[Samples, float | None]:
    """Bring `x` to `target_lufs` and keep it under the ceiling. Returns the signal and the loudness it had before.

    Only upward gain is capped: lifting a quiet recording far would lift the model's noise floor with it, so a
    very quiet input ends below the target but stays clean. Silence is returned unchanged with None.
    """
    measured = integrated_lufs(x)
    if measured is None:
        return x, None
    gain = 10 ** (min(target_lufs - measured, max_gain_db) / 20)
    return limit(x * np.float32(gain), ceiling_dbtp), measured
