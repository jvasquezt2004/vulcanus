from __future__ import annotations

import math

import numpy as np
import numpy.typing as npt

Array = npt.NDArray[np.float32]


def round_half_away(x: float) -> int:
    """Round to the nearest integer, halves away from zero (Python's round() goes to even)."""
    return int(math.copysign(math.floor(abs(x) + 0.5), x))


class Frontend:
    """Log-mel features, a time-to-frame mapping, and fixed-width crops around a frame."""

    def __init__(self, config: dict, mel_filters: Array):
        self.config = config
        self.n_fft: int = config["n_fft"]
        self.hop: int = config["hop_length"]
        self.sample_rate: int = config["sample_rate"]
        self.filters = mel_filters.reshape(config["n_mels"], self.n_fft // 2 + 1)
        # a Hann window shorter than the FFT, centered in it
        hann = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(config["win_length"]) / config["win_length"])
        self.window = np.zeros(self.n_fft, dtype=np.float32)
        left = (self.n_fft - config["win_length"]) // 2
        self.window[left : left + config["win_length"]] = hann

    def log_mel(self, samples: Array) -> Array:
        """A (mels, frames) matrix of natural-log mel energies, standardized over the whole matrix."""
        padded = np.pad(samples, self.n_fft // 2, mode="reflect")
        slices = np.lib.stride_tricks.sliding_window_view(padded, self.n_fft)[:: self.hop]
        spectrum = np.fft.rfft(slices * self.window, axis=1)
        power = (spectrum.real**2 + spectrum.imag**2).astype(np.float32)
        return standardize(np.log(power @ self.filters.T + np.float32(self.config["log_eps"])).T)

    def time_to_frame(self, seconds: float) -> int:
        return round_half_away(seconds * self.sample_rate / self.hop)

    def crop(self, log_mel: Array, center: int, width: int) -> Array:
        """`width` frames centered on `center`; frames past either end are mirrored. Re-standardized."""
        frames = log_mel.shape[1]
        index = center - width // 2 + np.arange(width)
        index = np.where(index < 0, -index, index)
        index = np.where(index >= frames, 2 * (frames - 1) - index, index)
        return standardize(log_mel[:, np.clip(index, 0, frames - 1)])


def standardize(x: Array) -> Array:
    x = x - x.mean()
    std = math.sqrt(float((x * x).mean()))
    return (x * np.float32(1 / std if std > 1e-8 else 1e8)).astype(np.float32)
