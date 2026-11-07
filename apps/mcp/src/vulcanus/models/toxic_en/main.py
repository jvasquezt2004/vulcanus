from __future__ import annotations

from vulcanus.models.toxic.main import Toxic


class ToxicEn(Toxic):
    """The English specialist of `Toxic`: the same three content heads and ten target heads, the
    same pipeline and thresholds, from a smaller English-only encoder (about a fifth of the
    parameters). On English it scores slightly above the multilingual model, like Whisper's `.en`
    models; for any other language use `Toxic`."""

    repo_id = "desert-ant-labs/toxic-en"
    revision = "main"  # its own repo did not change layout; the pin on Toxic belongs to the multilingual repo
    graph_file = "toxic-en.onnx"
    meta_file = "toxic-en_meta.json"
    patterns = (graph_file, "tokenizer.json", meta_file)
