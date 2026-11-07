from __future__ import annotations

import numpy as np
from tokenizers import Tokenizer

from vulcanus_redact.model import Model
from vulcanus.models.toxic.results import Head, Toxicity

REPO_ID = "desert-ant-labs/toxic"


class Toxic(Model):
    """Hate-speech triage for 23 European languages.

    One text goes through a short pipeline around a single ONNX graph:

        text -> tokenize -> graph -> logits -> scores -> flags

    The graph is XLM-RoBERTa with two multi-label outputs: three content heads
    (HATEFUL, ABUSIVE, THREAT) and ten target heads (who the hate is aimed at).
    """

    repo_id = REPO_ID
    # The repo moved to a new layout and metadata schema with "Weights v0.2.2" (files under onnx-mixed/, flat thresholds, no per-language ones);
    # this class reads the previous one. Moving to v0.2.2 means rewriting `_decide` and the docs, so until then it stays on the last commit it fits.
    revision = "3553f77942789ade867a462387bc2dbf8e92743f"
    graph_file = "toxic.onnx"
    meta_file = "toxic_meta.json"
    patterns = (graph_file, "tokenizer.json", meta_file)

    def setup(self) -> None:
        self.meta = self.assets.json(self.meta_file)
        self.max_length: int = self.meta["recommended"]["max_length"]
        self.runner = self.graph(self.graph_file)
        self.tokenizer = self._load_tokenizer()

    def classify(self, text: str, *, language: str | None = None) -> Toxicity:
        """Score one text. `language` (e.g. "de") picks per-language thresholds; it is not detected."""
        ids, mask = self._tokenize(text)
        content, targets = self._run(ids, mask)
        return self._decide(content, targets, language)

    def _load_tokenizer(self) -> Tokenizer:
        """Load tokenizer.json and make it produce exactly what the graph accepts.

        TODO: the graph's input is a fixed [1, max_length] (see `self.max_length`), so the
        tokenizer must truncate longer texts and pad shorter ones to that length.
        Padding needs the id of "<pad>"; ask the tokenizer for it, don't hardcode it.
        Tokenizer.from_file, enable_truncation and enable_padding are what you need.
        """
        tokenizer = Tokenizer.from_file(str(self.assets.path("tokenizer.json")))
        pad_id = tokenizer.token_to_id("<pad>")
        tokenizer.enable_truncation(max_length=self.max_length)
        tokenizer.enable_padding(length=self.max_length, pad_id=pad_id, pad_token="<pad>")

        return tokenizer

    def _tokenize(self, text: str) -> tuple[list[int], list[int]]:
        """Return (input_ids, attention_mask), both exactly `max_length` long.

        TODO: the mask is 1 for real tokens and 0 for padding; the tokenizer already
        gives it to you. The ids should start with <s> and end the text with </s>
        (the tokenizer's post-processor adds these for you).
        """
        encoded = self.tokenizer.encode(text)
        return encoded.ids, encoded.attention_mask

    def _run(self, ids: list[int], mask: list[int]) -> tuple[np.ndarray, np.ndarray]:
        """Run the graph and return (content_logits[3], target_logits[10]) as 1-D arrays.

        TODO: inputs are named "input_ids" and "attention_mask" and need a batch dimension
        ([ids], not ids). Outputs are named "content_logits" ([1, 3]) and
        "target_logits" ([1, 10]); drop the batch dimension. OrtRunner casts the
        lists to the int64 the graph wants.
        """
        out = self.runner({"input_ids": [ids], "attention_mask": [mask]})
        return out["content_logits"][0], out["target_logits"][0]

    def _decide(self, content: np.ndarray, targets: np.ndarray, language: str | None) -> Toxicity:
        """Turn logits into scores and flags.

        Scores are sigmoid(logit): the heads are multi-label, so there is no softmax.
        A content head is flagged when its score reaches its threshold, taken from the
        language's entry when it has one and from the head's default otherwise. Target
        heads only mean something when HATEFUL fired, so `targets` is empty otherwise.
        """
        content_scores = 1 / (1 + np.exp(-content))
        target_scores = 1 / (1 + np.exp(-targets))

        disabled = self.meta["disabled_heads"]
        heads = []
        for label, score in zip(self.meta["content_labels"], content_scores):
            entry = self.meta["content_thresholds"][label]
            threshold = entry.get("per_language", {}).get(language, entry["default"])
            heads.append(Head(label=label, score=float(score), flagged=label not in disabled and score >= threshold))

        target_heads = []
        if any(h.flagged for h in heads if h.label == "HATEFUL"):
            threshold = self.meta["recommended"]["threshold"]
            for label, score in zip(self.meta["target_labels"], target_scores):
                target_heads.append(Head(label=label, score=float(score), flagged=score >= threshold))

        return Toxicity(flagged=any(h.flagged for h in heads), content=heads, targets=target_heads, language=language)
