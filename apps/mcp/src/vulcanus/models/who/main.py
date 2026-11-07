from __future__ import annotations

import numpy as np

from vulcanus.core.audio import AudioInput, load_audio
from vulcanus_redact.model import Model
from vulcanus.models.who import voices
from vulcanus.models.who.decision import Decision, FrameClock, Stretch, sigmoid
from vulcanus.models.who.frontend import Frontend
from vulcanus.models.who.results import Diarization
from vulcanus.models.who.voices import Embedding, LabelledTurn, Piece

FOLDER = "onnx-int8/"


class Lane:
    """A query that spoke in one piece: its turns, and the frames where it spoke alone."""

    def __init__(self, piece: int, turns: list[LabelledTurn], solo: np.ndarray, offset: int):
        self.piece, self.turns, self.solo, self.offset = piece, turns, solo, offset


class Who(Model):
    """Speaker diarization: who spoke when, as per-speaker turns, in one pass over the audio.

        audio -> log-mel -> encoder -> 50 "queries", each with a presence score and a mask over time
              -> a query is a speaker where its presence is high, and talks where its mask is on

    The graphs read fixed windows: 60 s and 300 s. A longer recording is cut into 300 s pieces, each
    diarized alone, and the pieces are then joined by voice: every speaker found in a piece gets a voice
    print, and speakers with similar prints are the same person. Overlapping speech is reported for both.
    """

    repo_id = "desert-ant-labs/who"
    patterns = (FOLDER + "*",)

    def setup(self) -> None:
        meta = self.assets.json(FOLDER + "who_meta.json")
        if meta["model"]["id"] != "who" or meta["schema"] != 2 or meta["model"]["architecture"] != "eend_m2f":
            raise ValueError("unsupported Who model files")
        self.meta = meta
        self.sample_rate: int = meta["audio"]["sample_rate"]
        self.dim: int = meta["model"]["dim"]
        self.queries: int = meta["model"]["queries"]
        self.step: float = meta["frames"]["step_s"]
        self.clock = FrameClock(self.step, meta["frames"]["first_centre_s"])
        decision = meta["decision"]
        self.decision = Decision(decision["presence_threshold"], decision["mask_threshold"], decision["rule"], decision["pool"])
        self.windows = sorted(meta["windows"], key=lambda w: w["frames"])
        self.graphs = {
            w["encoder"]["compiled"]: self.graph(FOLDER + w["encoder"]["compiled"]) for w in self.windows
        } | {w["queries"]["compiled"]: self.graph(FOLDER + w["queries"]["compiled"]) for w in self.windows}
        self.frontend = Frontend(meta["frontend"], self.sample_rate, self.assets.path(FOLDER + "who_mel_banks.f32").read_bytes())

        voice = meta["voice"]
        self.voice = voice
        self.voice_frontend = Frontend(voice["frontend"], self.sample_rate, self.assets.path(FOLDER + "who_voice_banks.f32").read_bytes())
        self.voice_graph = self.graph(FOLDER + voice["compiled"])
        self.embedding = Embedding(self.assets.path(FOLDER + voice["embedding"]["weights"]).read_bytes())
        if self.embedding.columns != voice["columns_dim"]:
            raise ValueError("the embedding file does not match the voice graph")

    def diarize(self, audio: AudioInput, *, sample_rate: int | None = None) -> Diarization:
        """Who spoke when in `audio`: a file path or an array (arrays need `sample_rate`)."""
        samples = load_audio(audio, self.sample_rate, source_rate=sample_rate)
        if len(samples) == 0:
            raise ValueError("no samples")
        seconds = len(samples) / self.sample_rate
        mel_frames = self.frontend.frames(len(samples))
        if mel_frames == 0:
            raise ValueError("the audio is shorter than one frame")

        pieces = voices.cut(mel_frames, self.windows[-1]["frames"])
        means = self.frontend.means(samples)
        if len(pieces) == 1:
            presence, masks, _ = self._graphs(samples, pieces[0], means)
            stretches = self.decision.stretches(sigmoid(presence), sigmoid(masks))
            return Diarization.from_labelled([self._turn(s, s.query, 0.0) for s in stretches], seconds)

        lanes: list[Lane] = []
        for index, piece in enumerate(pieces):
            presence, masks, _ = self._graphs(samples, piece, means)
            lanes += self._lanes(index, piece, presence, masks)
        labels = self._join(lanes, samples, mel_frames)
        turns = [LabelledTurn(t.start, t.end, label) for lane, label in zip(lanes, labels) for t in lane.turns]
        return Diarization.from_labelled(voices.join_touching(turns), seconds)

    # --- one piece ---------------------------------------------------------------------------------------------

    def logits(self, audio: AudioInput, *, sample_rate: int | None = None) -> tuple[np.ndarray, np.ndarray, np.ndarray, int]:
        """The raw graph outputs for audio that fits one piece: (presence [50], masks [50, frames], queries [50, 256], frames)."""
        samples = load_audio(audio, self.sample_rate, source_rate=sample_rate)
        frames = self.frontend.frames(len(samples))
        if frames == 0 or frames > self.windows[-1]["frames"]:
            raise ValueError(f"audio must be between one frame and {self.windows[-1]['frames']} frames long")
        presence, masks, queries = self._graphs(samples, Piece(0, frames), self.frontend.means(samples))
        return presence, masks, queries, frames

    def _graphs(self, samples: np.ndarray, piece: Piece, means: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Run encoder then queries on one piece. Returns presence logits [queries], mask logits
        [queries, piece.frames] and the query vectors [queries, dim]."""
        window = next((w for w in self.windows if w["frames"] >= piece.frames), self.windows[-1])
        mel = self.frontend.features(samples, piece.first, piece.frames, means)
        padded = np.empty((window["frames"], self.frontend.mels), np.float32)
        padded[: piece.frames] = mel
        padded[piece.frames :] = mel[-1]  # the window is fixed-size: pad with the last real frame

        encoder, queries = window["encoder"], window["queries"]
        memory, frames = (self.graphs[encoder["compiled"]]({encoder["inputs"][0]: padded[None]})[name][0] for name in encoder["outputs"])
        inputs = {queries["inputs"][0]: memory[None]}
        at = 0
        for name, chunk in zip(queries["inputs"][1:], window["chunks"]):
            inputs[name] = frames[None, at : at + chunk]
            at += chunk
        out = self.graphs[queries["compiled"]](inputs)

        names = queries["outputs"]
        masks = np.zeros((self.queries, piece.frames), np.float32)
        at = 0
        for name, chunk in zip(names[2:], window["chunks"]):
            keep = min(chunk, piece.frames - at)
            if keep <= 0:
                break
            masks[:, at : at + keep] = out[name][0][:, :keep]
            at += chunk
        return out[names[0]][0], masks, out[names[1]][0]

    def _turn(self, stretch: Stretch, label: int, offset: float) -> LabelledTurn:
        start, end = self.clock.bounds(stretch)
        return LabelledTurn(start + offset, end + offset, label)

    def _lanes(self, index: int, piece: Piece, presence: np.ndarray, masks: np.ndarray) -> list[Lane]:
        """The speakers of one piece. A lane's `solo` marks the frames where it is the only one talking."""
        probabilities = sigmoid(masks)
        stretches = self.decision.stretches(sigmoid(presence), probabilities)
        decided = sorted({s.query for s in stretches})
        on = probabilities[decided] > self.decision.mask_threshold
        alone = on & (on.sum(axis=0) == 1)
        offset = piece.first * self.step
        return [
            Lane(
                index,
                [self._turn(s, index * self.queries + query, offset) for s in stretches if s.query == query],
                alone[row].astype(np.float32),
                piece.first,
            )
            for row, query in enumerate(decided)
        ]

    # --- joining the pieces -----------------------------------------------------------------------------------

    def _join(self, lanes: list[Lane], samples: np.ndarray, mel_frames: int) -> list[int]:
        """One speaker label per lane: voice prints from where each lane speaks alone, then clustering."""
        voice, join = self.voice, self.meta["join"]
        per_column, width = voice["mel_frames_per_column"], voice["mel_frames"]
        voice_means = self.voice_frontend.means(samples)
        used = min(self.voice_frontend.frames(len(samples)), mel_frames) // per_column * per_column
        columns = used // per_column
        minimum = round(join["min_solo_s"] / self.step)

        # a lane needs enough solo speech to have a voice at all
        masks = [voices.column_mask(lane.solo, lane.offset, columns, per_column) if lane.solo.sum() >= minimum else None for lane in lanes]
        pools = [self.embedding.pool() if mask is not None else None for mask in masks]

        windows = voices.windows(used, width, voice["margin_mel_frames"], per_column)
        for window in windows:
            placed = slice(window.place_low, window.place_low + window.keep_high - window.keep_low)
            if not any(mask is not None and mask[placed].any() for mask in masks):
                continue  # no lane has a solo column here, so this window adds to no voice
            available = min(width, used - window.start)
            x = np.zeros((width, self.voice_frontend.mels), np.float32)
            x[:available] = self.voice_frontend.features(samples, window.start, available, voice_means)
            out = self.voice_graph({voice["inputs"][0]: x[None]})[voice["outputs"][0]][0]  # (width / per_column, columns)
            for row in range(window.keep_low, window.keep_high):
                column = window.place_low + (row - window.keep_low)
                for mask, pool in zip(masks, pools):
                    if mask is not None and mask[column] and pool is not None:
                        pool.add(out[row])

        prints, voiced = [], []
        for g, pool in enumerate(pools):
            vector = self.embedding.embed(pool) if pool is not None else None
            if vector is not None:
                prints.append(vector)
                voiced.append(g)
        labels = [-1] * len(lanes)
        for g, label in zip(voiced, voices.average_linkage(prints, join["cosine"])):
            labels[g] = label

        if join.get("voiceless") == "fold" and voiced:
            # a lane with no voice takes the speaker of the voiced lane nearest it in time
            for g in range(len(lanes)):
                if labels[g] < 0:
                    labels[g] = labels[voices.nearest(lanes[g].turns, [lanes[v].turns for v in voiced], voiced)]
            return voices.first_appearance(labels)
        spare = max(labels, default=-1) + 1
        for g in range(len(lanes)):
            if labels[g] < 0:
                labels[g], spare = spare, spare + 1
        return labels
