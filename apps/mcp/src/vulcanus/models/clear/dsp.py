"""The DeepFilterNet 3 front end: STFT, ERB and complex features, and the inverse STFT.

These constants and the state-init ramps must match the model's training code, or it sees input it was
never trained on. Everything is frame-major: arrays are [frame, bin].
"""

from __future__ import annotations

import numpy as np
import numpy.typing as npt
from numpy.lib.stride_tricks import sliding_window_view

SAMPLE_RATE = 48_000
FFT_SIZE = 960
HOP = 480
N_FREQ = FFT_SIZE // 2 + 1  # 481
N_ERB = 32
N_DF = 96  # the lowest bins the model filters with a complex deep filter
CHUNK_FRAMES = 200  # the graph's fixed input length
LOOKAHEAD = 2  # the model reads features this many frames ahead of its spectrum
NORM_ALPHA = 0.99  # round(exp(-hop / sample_rate / tau), 3) with tau = 1 s

# Bins per ERB band, fixed at training time; they add up to N_FREQ.
ERB_WIDTHS = (2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 5, 5, 7, 7, 8, 10, 12, 13, 15, 18, 20, 24, 28, 31, 37, 42, 50, 56, 67)
_ERB_EDGES = np.concatenate([[0], np.cumsum(ERB_WIDTHS)[:-1]])

Samples = npt.NDArray[np.float32]
Spectrum = npt.NDArray[np.complex64]

# Vorbis window: sin(pi/2 * sin^2(pi/2 * (n + 0.5) / (N / 2))).
_n = np.arange(FFT_SIZE, dtype=np.float64)
WINDOW = np.sin(0.5 * np.pi * np.sin(0.5 * np.pi * (_n + 0.5) / (FFT_SIZE // 2)) ** 2).astype(np.float32)
_FORWARD_GAIN = np.float32(2 * HOP / FFT_SIZE**2)  # 1 / 960


def pad_input(samples: Samples) -> Samples:
    """Lay the signal out for the STFT: `FFT_SIZE - HOP` zeros in front, zeros behind to a whole number of frames.

    Non-finite samples become silence. The leading zeros undo the analysis-synthesis delay.
    """
    lead = FFT_SIZE - HOP
    body = max(FFT_SIZE, -(-len(samples) // HOP) * HOP + FFT_SIZE)
    padded = np.zeros(lead + max(body, len(samples)), dtype=np.float32)
    padded[lead : lead + len(samples)] = np.nan_to_num(samples, nan=0.0, posinf=0.0, neginf=0.0)
    return padded


def frame_count(padded: Samples) -> int:
    return (len(padded) - FFT_SIZE) // HOP + 1 if len(padded) >= FFT_SIZE else 0


def stft(padded: Samples, first: int, count: int) -> Spectrum:
    """Spectrum of frames `first` to `first + count`, shape [count, N_FREQ]."""
    frames = sliding_window_view(padded, FFT_SIZE)[first * HOP : (first + count - 1) * HOP + 1 : HOP]
    return (np.fft.rfft(frames * WINDOW, axis=1) * _FORWARD_GAIN).astype(np.complex64)


def istft_add(out: Samples, spectrum: Spectrum, first: int) -> None:
    """Window the inverse transform of each frame and overlap-add it into `out` (which starts at frame 0)."""
    frames = np.fft.irfft(spectrum, n=FFT_SIZE, axis=1) * (FFT_SIZE * WINDOW)  # undo the 1 / FFT_SIZE of both gains
    for i, frame in enumerate(frames):
        start = (first + i) * HOP
        out[start : start + FFT_SIZE] += frame


def synthesis_length(frames: int) -> int:
    return (frames - 1) * HOP + FFT_SIZE


def _running_mean_matrix(n: int) -> npt.NDArray[np.float64]:
    """M[t, k] = (1 - a) * a^(t - k) for k <= t: the whole recursion s[t] = (1 - a) x[t] + a s[t-1] as one product."""
    t = np.arange(n)
    lag = t[:, None] - t[None, :]
    return np.where(lag >= 0, (1 - NORM_ALPHA) * NORM_ALPHA ** np.maximum(lag, 0), 0.0)


class Features:
    """The two running-mean normalizations of DeepFilterNet 3, carried from one block of frames to the next.

    Feed spectra in order, any block length up to `MAX_BLOCK`; the result equals one pass over the whole signal.
    The states start on a ramp (-60 to -90 dB for ERB, 1e-3 to 1e-4 for the complex features), not at zero.
    """

    MAX_BLOCK = 256
    _MATRIX = _running_mean_matrix(MAX_BLOCK)

    def __init__(self) -> None:
        self.erb_state = np.linspace(-60.0, -90.0, N_ERB)
        self.df_state = np.linspace(1e-3, 1e-4, N_DF)

    def _smooth(self, state: npt.NDArray[np.float64], values: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
        n = len(values)
        decay = NORM_ALPHA ** np.arange(1, n + 1)
        smoothed = self._MATRIX[:n, :n] @ values + decay[:, None] * state
        state[:] = smoothed[-1]
        return smoothed

    def __call__(self, spectrum: Spectrum) -> tuple[npt.NDArray[np.float32], Spectrum]:
        """`feat_erb` [frames, N_ERB] and `feat_spec` [frames, N_DF] for a block of spectra [frames, N_FREQ]."""
        if not 0 < len(spectrum) <= self.MAX_BLOCK:
            raise ValueError(f"a block is 1 to {self.MAX_BLOCK} frames, not {len(spectrum)}")
        power = spectrum.real.astype(np.float64) ** 2 + spectrum.imag.astype(np.float64) ** 2
        erb = np.add.reduceat(power, _ERB_EDGES, axis=1) / np.asarray(ERB_WIDTHS)
        erb_db = 10 * np.log10(erb + 1e-10)
        feat_erb = (erb_db - self._smooth(self.erb_state, erb_db)) / 40

        head = spectrum[:, :N_DF]
        magnitude = np.abs(head).astype(np.float64)
        feat_spec = head / np.sqrt(self._smooth(self.df_state, magnitude))
        return feat_erb.astype(np.float32), feat_spec.astype(np.complex64)
