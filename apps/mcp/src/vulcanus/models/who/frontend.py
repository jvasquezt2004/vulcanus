from __future__ import annotations

import numpy as np
import numpy.typing as npt

Samples = npt.NDArray[np.float32]
Features = npt.NDArray[np.float32]

PIECE_FRAMES = 6000  # frames processed at a time, to bound memory


class Frontend:
    """The Kaldi-style log-mel filterbank the model was trained on, computed outside the graphs
    because half precision would flush the quiet bins of a power spectrum to zero.

    Per 25 ms frame (400 samples, every 10 ms): scale to 16-bit range, remove the DC offset,
    pre-emphasize, apply a Hamming window, take the power spectrum (512-point FFT), weight it by
    the mel filters, and take the log. The mean of each mel over the whole recording is then
    subtracted, so a recording's overall level and coloration drop out.
    """

    def __init__(self, info: dict, sample_rate: int, banks: bytes):
        self.sample_rate = sample_rate
        self.frame: int = info["frame_samples"]
        self.shift: int = info["shift_samples"]
        self.n_fft: int = info["n_fft"]
        self.mels: int = info["n_mels"]
        self.preemphasis: float = info["preemphasis"]
        self.scale: float = info["scale"]
        self.floor: float = info["log_floor"]

        mels, bins = np.frombuffer(banks, "<u4", 2)
        if (int(mels), int(bins)) != (self.mels, self.n_fft // 2 + 1) or len(banks) != 8 + 4 * int(mels) * int(bins):
            raise ValueError("the mel bank table does not match the frontend geometry")
        # (bins, mels): a power spectrum times this is its mel energies
        self.banks = np.ascontiguousarray(np.frombuffer(banks, "<f4", int(mels) * int(bins), 8).reshape(int(mels), int(bins)).T)
        self.window = (0.54 - 0.46 * np.cos(2 * np.pi * np.arange(self.frame) / (self.frame - 1))).astype(np.float32)

    def frames(self, n_samples: int) -> int:
        """How many frames fit in `n_samples`. A frame needs a full 400 samples; there is no padding."""
        return 0 if n_samples < self.frame else 1 + (n_samples - self.frame) // self.shift

    def _log_mel(self, samples: Samples, first: int, count: int) -> Features:
        if count <= 0:
            return np.zeros((0, self.mels), np.float32)
        index = (first + np.arange(count))[:, None] * self.shift + np.arange(self.frame)[None, :]
        x = samples[index].astype(np.float64) * self.scale
        x -= x.mean(axis=1, keepdims=True)
        emphasized = x.copy()
        emphasized[:, 1:] = x[:, 1:] - self.preemphasis * x[:, :-1]
        emphasized[:, 0] = x[:, 0] * (1 - self.preemphasis)
        spectrum = np.fft.rfft(emphasized * self.window, n=self.n_fft, axis=1)
        power = (spectrum.real**2 + spectrum.imag**2).astype(np.float32)
        return np.log(np.maximum(power @ self.banks, np.float32(self.floor))).astype(np.float32)

    def means(self, samples: Samples) -> Features:
        """The mean of each mel over all frames of the recording."""
        total = self.frames(len(samples))
        sums = np.zeros(self.mels, np.float64)
        for first in range(0, total, PIECE_FRAMES):
            sums += self._log_mel(samples, first, min(PIECE_FRAMES, total - first)).sum(axis=0, dtype=np.float64)
        return (sums / total if total else sums).astype(np.float32)

    def features(self, samples: Samples, first: int, count: int, means: Features) -> Features:
        """`count` frames starting at frame `first`, with the recording's mean removed: (count, mels)."""
        return self._log_mel(samples, first, count) - means
