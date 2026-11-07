from __future__ import annotations

import time
from typing import Any, Callable, Sequence

import numpy as np

from vulcanus_redact.assets import Assets
from vulcanus.core.audio import AudioInput, chunk_audio, load_audio
from vulcanus_redact.model import Model
from vulcanus.models.voz.results import Transcript, Word

# Voz is NVIDIA's Parakeet TDT 0.6B v3 repackaged; this is the standard ONNX export of the same weights.
REPO_ID = "istupakov/parakeet-tdt-0.6b-v3-onnx"

SAMPLE_RATE = 16_000
FRAME_SECONDS = 0.08
MAX_TOKENS_PER_STEP = 10


def group_words(tokens: Sequence[tuple[str, int]], offset: float = 0.0) -> list[Word]:
    """Merge (piece, encoder_frame) pairs into words; "▁" marks a word start."""
    words: list[Word] = []
    for piece, frame in tokens:
        if piece.startswith("<"):
            continue
        t = offset + frame * FRAME_SECONDS
        if piece.startswith("▁") or not words:
            if words:
                words[-1].end = min(words[-1].end, t)
            words.append(Word(text=piece.removeprefix("▁"), start=t, end=t + FRAME_SECONDS))
        else:
            words[-1].text += piece
            words[-1].end = t + FRAME_SECONDS
    return [w for w in words if w.text]


class Voz(Model):
    """Speech to text with word timestamps.

    A transcription is a pipeline of three ONNX graphs with plain Python between them:

        audio -> chunks -> [preprocessor -> encoder -> greedy decode loop] -> words

    - preprocessor (nemo128.onnx): waveform -> 128-bin log-mel features
    - encoder (encoder-model.onnx): features -> one 1024-vector per 80 ms of audio
    - decoder (decoder_joint-model.onnx): one step of the transducer; called in a loop
      by `_greedy_tdt`, which is where tokens and their frame positions come from
    """

    repo_id = REPO_ID
    sample_rate = SAMPLE_RATE

    def __init__(self, assets: Assets, *, precision: str = "int8", **kwargs: Any):
        self.precision = precision
        super().__init__(assets, **kwargs)

    @classmethod
    def files(cls, *, precision: str = "int8") -> list[str]:
        if precision not in ("int8", "fp32"):
            raise ValueError("precision must be 'int8' or 'fp32'")
        suffix = ".int8" if precision == "int8" else ""
        return [f"encoder-model{suffix}.onnx*", f"decoder_joint-model{suffix}.onnx", "nemo128.onnx", "vocab.txt"]

    def setup(self) -> None:
        suffix = ".int8" if self.precision == "int8" else ""
        self.preprocessor = self.graph("nemo128.onnx")
        self.encoder = self.graph(f"encoder-model{suffix}.onnx")
        self.decoder = self.graph(f"decoder_joint-model{suffix}.onnx")
        lines = self.assets.path("vocab.txt").read_text().splitlines()
        self.vocab = {int(i): piece for piece, i in (line.rsplit(" ", 1) for line in lines)}
        self.blank = max(self.vocab)
        self.vocab_size = self.blank + 1

    def transcribe(
        self,
        audio: AudioInput,
        *,
        sample_rate: int | None = None,
        max_chunk_seconds: float = 30.0,
        progress: Callable[[float, float], None] | None = None,
    ) -> Transcript:
        """Transcribe a file path or an array of samples (arrays need `sample_rate`).

        Audio longer than `max_chunk_seconds` is cut at quiet points and each piece is
        run through the pipeline on its own; word times are shifted back by the
        piece's start so they are relative to the whole recording. `progress(done, total)` is called
        after each piece with seconds of audio finished and in all.
        """
        started = time.perf_counter()
        samples = load_audio(audio, SAMPLE_RATE, source_rate=sample_rate)
        words: list[Word] = []
        duration = len(samples) / SAMPLE_RATE
        for start, end in chunk_audio(samples, SAMPLE_RATE, max_chunk_seconds):
            if end - start < SAMPLE_RATE // 20:
                continue
            tokens = self._transcribe_chunk(samples[start:end])
            words += group_words([(self.vocab[t], f) for t, f in tokens], offset=start / SAMPLE_RATE)
            if progress:
                progress(end / SAMPLE_RATE, duration)
        elapsed = time.perf_counter() - started
        return Transcript(
            text=" ".join(w.text for w in words),
            words=words,
            duration=duration,
            realtime_factor=duration / elapsed if elapsed > 0 else 0.0,
        )

    def _transcribe_chunk(self, samples: np.ndarray) -> list[tuple[int, int]]:
        """Run one chunk (mono 16 kHz, up to ~30 s) through the three graphs.

        Returns (token_id, encoder_frame) pairs; one frame is FRAME_SECONDS long.
        """
        feats = self.preprocessor({"waveforms": samples[None], "waveforms_lens": [len(samples)]})
        enc = self.encoder({"audio_signal": feats["features"], "length": feats["features_lens"]})
        n_frames = int(enc["encoded_lengths"][0])
        frames = enc["outputs"][0].T[:n_frames]  # (T, 1024)
        return self._greedy_tdt(frames)

    def _greedy_tdt(self, frames: np.ndarray) -> list[tuple[int, int]]:
        """Greedy token-and-duration transducer decode; returns (token_id, frame) pairs.

        Each step feeds the decoder one encoder frame plus the last emitted token, and
        its output holds two things: scores for every token (the last one is "blank",
        meaning nothing is said here) and scores for a duration, how many frames to
        skip afterwards. Only a real token updates the decoder's memory (`state1`,
        `state2`) and is appended to the output. After a blank we always move at least
        one frame; `MAX_TOKENS_PER_STEP` stops a zero duration from looping forever.
        """
        state1 = np.zeros((2, 1, 640), dtype=np.float32)
        state2 = np.zeros((2, 1, 640), dtype=np.float32)
        out: list[tuple[int, int]] = []
        t = emitted = 0
        while t < len(frames):
            prev = out[-1][0] if out else self.blank
            res = self.decoder(
                {
                    "encoder_outputs": frames[t].reshape(1, -1, 1),
                    "targets": [[prev]],
                    "target_length": [1],
                    "input_states_1": state1,
                    "input_states_2": state2,
                }
            )
            logits = res["outputs"].reshape(-1)
            token = int(logits[: self.vocab_size].argmax())
            step = int(logits[self.vocab_size :].argmax())
            if token != self.blank:
                state1, state2 = res["output_states_1"], res["output_states_2"]
                out.append((token, t))
                emitted += 1
            if step > 0:
                t += step
                emitted = 0
            elif token == self.blank or emitted == MAX_TOKENS_PER_STEP:
                t += 1
                emitted = 0
        return out
