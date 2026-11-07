from __future__ import annotations

import math

import numpy as np
from pydantic import BaseModel

from vulcanus.core.model import Model
from vulcanus.core.unigram import RdtkTokenizer
from vulcanus.models.redact import chunks, deterministic, pipeline
from vulcanus.models.redact.spans import Span

LABELS = [
    "GIVEN_NAME", "SURNAME", "STREET_NAME", "BUILDING_NUMBER", "SECONDARY_ADDRESS", "CITY", "STATE", "ZIP_CODE", "EMAIL", "PHONE",
    "CREDIT_CARD", "BANK_ACCOUNT", "ROUTING_NUMBER", "IP_ADDRESS", "URL", "GOVERNMENT_ID", "PASSPORT", "DRIVERS_LICENSE", "TAX_ID",
    "SSN", "IMEI", "ORG",
]  # fmt: skip
DEFAULT_LABELS = set(LABELS) - {"ORG"}  # organisations are detected but not redacted unless asked for

SEQUENCE = 256  # the graph reads exactly this many tokens
MAX_CONTENT = SEQUENCE - 2  # room for <s> and </s>
STRIDE = 64  # consecutive windows share this many tokens, so an entity on an edge is seen whole once
STEP = MAX_CONTENT - STRIDE
LOW_SCORE = 0.3  # tokens below this are ignored; spans between this and the threshold may still be rescued
PAD_ID = 1


class Item(BaseModel):
    label: str
    original: str
    placeholder: str  # like "[EMAIL_1]"
    confidence: float
    start: int
    end: int


class Redaction(BaseModel):
    redacted_text: str
    items: list[Item]

    def restore(self, processed: str) -> str:
        """Put the original values back into text that still contains the placeholders, for
        example an LLM's reply to the redacted text."""
        for item in self.items:
            processed = processed.replace(item.placeholder, item.original)
        return processed


class Redact(Model):
    """Finds personal data in text and replaces it with placeholders, in 27 languages.

        text -> patterns (IDs, cards, emails...) -> mask those -> tagger (names, addresses)
             -> repair the spans -> merge both sources -> replace with [LABEL_n]

    Structured data (emails, IBANs, national IDs...) is found by patterns gated by checksums and
    nearby words, because it has a format. Names and addresses have none, so a token classifier
    tags them, one 256-token window at a time. The output can be sent to an LLM and the reply
    passed through `Redaction.restore` to put the real values back.
    """

    repo_id = "desert-ant-labs/redact"
    patterns = ("redact.tflite", "redact_tokenizer.bin", "labels.json")

    def setup(self) -> None:
        self.tokenizer = RdtkTokenizer(self.assets.path("redact_tokenizer.bin").read_bytes())
        self.id2label = {int(k): v for k, v in self.assets.json("labels.json")["id2label"].items()}
        self.runner = self.graph("redact.tflite")

    def redact(self, text: str, *, min_confidence: float = 0.6, labels: set[str] | None = None) -> Redaction:
        """Replace personal data with placeholders. Detections below `min_confidence` are ignored;
        `labels` restricts which kinds are redacted (default: everything except ORG)."""
        allowed = DEFAULT_LABELS if labels is None else labels
        spans = sorted((s for s in self._detect(text, min_confidence) if s.label in allowed), key=lambda s: (s.start, s.end))
        counts: dict[str, int] = {}
        items: list[Item] = []
        out: list[str] = []
        last = 0
        for s in spans:
            if s.label not in LABELS or not (last <= s.start < s.end <= len(text)):
                continue  # keep spans in order and non-overlapping
            counts[s.label] = counts.get(s.label, 0) + 1
            placeholder = f"[{s.label}_{counts[s.label]}]"
            items.append(Item(label=s.label, original=text[s.start : s.end], placeholder=placeholder, confidence=s.score, start=s.start, end=s.end))
            out += [text[last : s.start], placeholder]
            last = s.end
        out.append(text[last:])
        return Redaction(redacted_text="".join(out), items=items)

    def _detect(self, text: str, min_confidence: float) -> list[Span]:
        threshold = min(1.0, max(0.0, min_confidence)) if math.isfinite(min_confidence) else 0.6
        found = deterministic.detect(text, deterministic.OWNED | {"PHONE"})
        # PHONE stays visible to the tagger: it can refine a pattern match that is too loose
        masked = pipeline.mask_text(text, [s for s in found if s.label in deterministic.OWNED])
        model_spans = self._tag(pipeline.model_input(masked), threshold)
        return pipeline.clean_spans(text, pipeline.relabel_by_context(text, pipeline.resolve(found, model_spans)))

    def _tag(self, text: str, min_score: float) -> list[Span]:
        low = min(LOW_SCORE, min_score)
        best: dict[tuple[int, int, str], int] = {}  # overlapping chunks and windows re-emit spans
        scored: list[tuple[Span, float]] = []
        for start, end in chunks.ranges(text):
            self._score_chunk(text[start:end], start, low, best, scored)
        kept = pipeline.hysteresis(text, scored, min_score)
        kept = pipeline.merge_priority(kept)
        kept = pipeline.attach_building_numbers(text, pipeline.extend_particle_names(text, pipeline.bridge_name_gaps(text, pipeline.snap_spans(text, kept))))
        kept = pipeline.redact_secondary_address(text, pipeline.attach_state_codes(text, pipeline.redact_us_street(text, kept)))
        return pipeline.merge_priority(kept)

    def _score_chunk(self, text: str, base: int, low: float, best: dict, scored: list[tuple[Span, float]]) -> None:
        pieces = self.tokenizer.pieces(text)
        offsets = _token_offsets(text, [surface for _, surface in pieces])
        ids = [piece_id for piece_id, _ in pieces]
        i = 0
        while ids:
            end = min(i + MAX_CONTENT, len(ids))
            tags, tag_offsets, probs = self._run_window(ids[i:end], offsets[i:end])
            usable = [tag if p >= low else "O" for tag, p in zip(tags, probs)]
            for span in pipeline.bioes_to_spans(usable, tag_offsets):
                # a span's score is its most confident token
                score = max((p for (a, b), p in zip(tag_offsets, probs) if b > a and max(a, span.start) < min(b, span.end)), default=0.0)
                key = (base + span.start, base + span.end, span.label)
                if key in best:
                    scored[best[key]] = (scored[best[key]][0], max(scored[best[key]][1], score))
                else:
                    best[key] = len(scored)
                    scored.append((Span(*key), score))
            if end == len(ids):
                break
            i += STEP

    def _run_window(self, ids: list[int], offsets: list[tuple[int, int]]) -> tuple[list[str], list[tuple[int, int]], list[float]]:
        """Tag one window of tokens: the label and confidence of each, with <s> and </s> around them."""
        tokens = [self.tokenizer.bos, *ids, self.tokenizer.eos]
        length = len(tokens)
        input_ids = np.full((1, SEQUENCE), PAD_ID, np.int32)
        input_ids[0, :length] = tokens
        mask = np.zeros((1, SEQUENCE), np.int32)
        mask[0, :length] = 1
        feed = {"input_ids": input_ids, "attention_mask": mask}
        # some exports also take explicit positions and segment ids; this one may not
        if "position_ids" in self.runner.input_names:
            feed["position_ids"] = np.arange(SEQUENCE, dtype=np.int32)[None]
        if "token_type_ids" in self.runner.input_names:
            feed["token_type_ids"] = np.zeros((1, SEQUENCE), np.int32)
        logits = self.runner(feed)[self.runner.output_names[0]][0][:length].astype(np.float64)

        top = logits.argmax(axis=1)
        exp = np.exp(logits - logits.max(axis=1, keepdims=True))
        probs = (exp[np.arange(length), top] / exp.sum(axis=1)).tolist()
        tags = [self.id2label.get(int(k), "O") for k in top]
        return tags, [(0, 0), *offsets, (0, 0)], probs


def _token_offsets(text: str, surfaces: list[str]) -> list[tuple[int, int]]:
    """Where each token sits in `text`: scan forward for its surface, without the word-start mark.
    A token that can't be found (an unknown character) gets an empty span at the cursor."""
    cursor = 0
    out: list[tuple[int, int]] = []
    for surface in surfaces:
        core = surface.removeprefix("▁")
        if not core:
            out.append((cursor, cursor))
            continue
        found = text.find(core, cursor)
        if found < 0:
            out.append((cursor, cursor))
        else:
            out.append((found, found + len(core)))
            cursor = found + len(core)
    return out
