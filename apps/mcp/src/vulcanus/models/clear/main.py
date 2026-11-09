from __future__ import annotations

from typing import Any, Callable

import numpy as np
import numpy.typing as npt

from vulcanus.core.audio import AudioInput, load_audio
from vulcanus.models.clear import dsp, mastering
from vulcanus.models.clear.results import Enhancement
from vulcanus_redact.assets import Assets
from vulcanus_redact.model import Model

SAMPLE_RATE = dsp.SAMPLE_RATE
VARIANTS = ("studio", "natural")

# Delivery loudness targets in LUFS.
PODCAST_LUFS = -19.0  # Apple Podcasts
STREAMING_LUFS = -14.0  # Spotify and YouTube
BROADCAST_LUFS = -23.0  # EBU R128

Samples = npt.NDArray[np.float32]


class Clear(Model):
    """Speech enhancement: removes noise and room echo, then brings the loudness to a delivery target.

    It is DeepFilterNet 3 fine-tuned by Desert Ant Labs. One ONNX graph does the cleaning on windows of 200 frames
    (2 s) of spectrum; the code around it is the front end and the mastering:

        audio -> mono 48 kHz -> STFT -> ERB and complex features -> graph -> inverse STFT
              -> blend with the input -> loudness gain -> limiter

    `variant="studio"` (the default) is the more aggressive: silences sit close to zero. `"natural"` keeps room tone and
    the texture of breaths.
    """

    repo_id = "desert-ant-labs/clear"
    revision = "a1850043fc4ae6c7e644b572ab916f9a678b9d14"  # v0.3.0, the weights the SDK this was ported from ships

    def __init__(self, assets: Assets, *, variant: str = "studio", **kwargs: Any):
        self.variant = variant
        super().__init__(assets, **kwargs)

    @classmethod
    def files(cls, *, variant: str = "studio") -> list[str]:
        if variant not in VARIANTS:
            raise ValueError(f"variant must be one of {', '.join(VARIANTS)}")
        return [f"clear-{variant}.onnx"]

    def setup(self) -> None:
        self.runner = self.graph(f"clear-{self.variant}.onnx")

    def enhance(
        self,
        audio: AudioInput,
        *,
        sample_rate: int | None = None,
        strength: float = 1.0,
        loudness: float | None = PODCAST_LUFS,
        max_gain_db: float = 9.0,
        ceiling_dbtp: float = -1.5,
        progress: Callable[[float, float], None] | None = None,
    ) -> Enhancement:
        """Clean up the speech in `audio` and return it as mono 48 kHz.

        `strength` (0 to 1) blends the result with the original: 1 is fully cleaned. `loudness` is the integrated LUFS to
        reach, or None to leave the level as the model made it. The gain it takes to get there is capped at `max_gain_db`
        (a very quiet recording ends below the target rather than amplifying residual noise) and nothing may pass
        `ceiling_dbtp`. `progress(done, total)` is called after each 2 s window.
        """
        if not 0.0 <= strength <= 1.0:
            raise ValueError("strength must be between 0 and 1")
        source = load_audio(audio, SAMPLE_RATE, source_rate=sample_rate)
        if not len(source):
            raise ValueError("no audio to enhance")
        np.nan_to_num(source, copy=False, nan=0.0, posinf=0.0, neginf=0.0)  # in place: load_audio hands over its own array
        cleaned = self._denoise(source, progress)
        if strength < 1.0:
            cleaned = (strength * cleaned + (1.0 - strength) * source).astype(np.float32)
        measured: float | None = None
        if loudness is not None:
            cleaned, measured = mastering.master(cleaned, target_lufs=loudness, max_gain_db=max_gain_db, ceiling_dbtp=ceiling_dbtp)
        peak = mastering.true_peak_dbfs(cleaned)
        return Enhancement(
            samples=cleaned,
            sample_rate=SAMPLE_RATE,
            duration=len(cleaned) / SAMPLE_RATE,
            variant=self.variant,
            input_lufs=measured if loudness is not None else None,
            output_lufs=mastering.integrated_lufs(cleaned),
            true_peak_dbfs=peak if np.isfinite(peak) else None,
        )

    def _denoise(self, samples: Samples, progress: Callable[[float, float], None] | None) -> Samples:
        """The model over the whole signal: the cleaned audio, as long as the input."""
        padded = dsp.pad_input(samples)
        frames = dsp.frame_count(padded)

        # The feature normalization is a running mean over the whole file, so it is computed first, in order.
        features = dsp.Features()
        erb = np.empty((frames, dsp.N_ERB), dtype=np.float32)
        complex_features = np.empty((frames, dsp.N_DF), dtype=np.complex64)
        for first in range(0, frames, dsp.CHUNK_FRAMES):
            count = min(dsp.CHUNK_FRAMES, frames - first)
            erb[first : first + count], complex_features[first : first + count] = features(dsp.stft(padded, first, count))

        output = np.zeros(dsp.synthesis_length(frames), dtype=np.float32)
        total = -(-frames // dsp.CHUNK_FRAMES)
        for index in range(total):
            first = index * dsp.CHUNK_FRAMES
            count = min(dsp.CHUNK_FRAMES, frames - first)
            enhanced = self._run_window(dsp.stft(padded, first, count), erb, complex_features, first)
            dsp.istft_add(output, enhanced, first)
            if progress:
                progress(index + 1, total)
        lead = dsp.FFT_SIZE - dsp.HOP  # drop the delay that padding added
        return output[lead : lead + len(samples)]

    def _run_window(self, spectrum: dsp.Spectrum, erb: Any, complex_features: Any, first: int) -> dsp.Spectrum:
        """One window of up to 200 frames through the graph. The graph's length is fixed, so a short tail is zero-padded."""
        length = dsp.CHUNK_FRAMES
        count = len(spectrum)
        spec = np.zeros((1, 1, length, dsp.N_FREQ, 2), dtype=np.float32)
        spec[0, 0, :count, :, 0], spec[0, 0, :count, :, 1] = spectrum.real, spectrum.imag
        feat_erb = np.zeros((1, 1, length, dsp.N_ERB), dtype=np.float32)
        feat_spec = np.zeros((1, 1, length, dsp.N_DF, 2), dtype=np.float32)
        # The features the graph wants for a frame are the ones LOOKAHEAD frames later.
        available = min(length, len(erb) - first - dsp.LOOKAHEAD)
        if available > 0:
            source = slice(first + dsp.LOOKAHEAD, first + dsp.LOOKAHEAD + available)
            feat_erb[0, 0, :available] = erb[source]
            feat_spec[0, 0, :available, :, 0], feat_spec[0, 0, :available, :, 1] = complex_features[source].real, complex_features[source].imag
        result = self.runner({"spec": spec, "feat_erb": feat_erb, "feat_spec": feat_spec}, ["spec_enhanced"])["spec_enhanced"]
        return (result[0, 0, :count, :, 0] + 1j * result[0, 0, :count, :, 1]).astype(np.complex64)
