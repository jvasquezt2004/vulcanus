"""Apple Silicon acceleration for the ONNX graphs.

Two paths, in order of preference:

1. Convert the graph's weights to a cached MLX ``.safetensors`` with ``onnx2mlx``
   and run it through :class:`~vulcanus_redact.runtime.MlxRunner`. The callable is
   rebuilt on load so it is bound to the calling thread's MLX streams (a serialized
   ``.mlxfn`` bakes stream ids and fails when a tool runs on another thread).
2. Leave the graph as ONNX and let ONNX Runtime's MLX execution provider run the
   supported subgraphs on the GPU (with CPU fallback for the rest).

Every import of ``mlx``, ``onnx``, ``onnx2mlx`` and ``onnxruntime_ep_mlx`` is lazy:
on other platforms this module is a set of cheap no-ops. Opt in with
``VULCANUS_MLX=0|1`` to override detection (useful for tests).
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import sys
import threading
from dataclasses import dataclass
from importlib.util import find_spec
from pathlib import Path
from typing import Any, Sequence

from .assets import Assets, fetch
from .runtime import MlxRunner, Runner

DEFAULT_CACHE = Path.home() / ".cache" / "vulcanus" / "mlx"
DEFAULT_PROVIDERS = ("CPUExecutionProvider",)
MLX_PROVIDERS = ("MLXExecutionProvider", "CPUExecutionProvider")

# Bump when the artifact format, the metadata schema, or the chosen sample-input
# strategy changes: every cache key includes it so stale conversions are rebuilt.
SETUP_VERSION = 3

# ONNX TensorProto values we meet in these graphs (kept as ints so `onnx` stays optional).
_ONNX_DTYPES = {1: "float32", 10: "float16", 11: "float64", 7: "int64", 6: "int32", 9: "bool"}

_MANIFEST_LOCK = threading.Lock()
_EP_LOCK = threading.Lock()
_EP_REGISTERED = False


def is_apple_silicon() -> bool:
    """Whether to use MLX on this machine. ``VULCANUS_MLX`` overrides detection."""
    override = os.environ.get("VULCANUS_MLX", "").strip().lower()
    if override in {"1", "true", "yes", "on"}:
        return True
    if override in {"0", "false", "no", "off"}:
        return False
    return sys.platform == "darwin" and platform.machine() == "arm64"


@dataclass(frozen=True)
class Capabilities:
    mac: bool
    converter: bool  # mlx + onnx + onnx2mlx are importable
    ep: bool  # onnxruntime_ep_mlx is importable
    mlx_version: str = ""
    converter_version: str = ""


def capabilities() -> Capabilities:
    """Probe optional dependencies without importing the heavy ones."""
    mac = is_apple_silicon()
    if not mac:
        return Capabilities(False, False, False)
    converter = all(find_spec(name) is not None for name in ("mlx", "onnx", "onnx2mlx"))
    ep = find_spec("onnxruntime_ep_mlx") is not None
    mlx_version = converter_version = ""
    if converter:
        try:
            import mlx.core as mx
            import onnx2mlx

            mlx_version = getattr(mx, "__version__", "") or ""
            converter_version = onnx2mlx.__version__
        except Exception:  # a half-installed optional extra is not fatal
            converter = False
    return Capabilities(mac, converter, ep, mlx_version, converter_version)


def register_mlx_ep() -> bool:
    """Register the MLX execution provider once, before any session is created."""
    global _EP_REGISTERED
    if not is_apple_silicon():
        return False
    with _EP_LOCK:
        if _EP_REGISTERED:
            return True
        try:
            import onnxruntime_ep_mlx

            onnxruntime_ep_mlx.register_execution_provider_library()
            _EP_REGISTERED = True
        except Exception as e:
            _log(f"MLX execution provider unavailable: {type(e).__name__}: {e}")
            return False
    return True


def _log(message: str) -> None:
    print(f"vulcanus: {message}", file=sys.stderr, flush=True)


# --- what to convert ---------------------------------------------------------------------------


@dataclass(frozen=True)
class OnnxSpec:
    """A graph in a Hugging Face repo. ``preconvert`` means it is cheap enough to fetch on first start."""

    repo_id: str
    revision: str
    file: str
    pattern: str | None = None  # download glob, when wider than `file` (external data)
    preconvert: bool = False

    @property
    def download_pattern(self) -> str:
        return self.pattern or self.file


# Empirically checked on an M5 Max with onnx2mlx 0.0.5. The convertibles have
# fixed input shapes, which lets us export a plain (non-shapeless) .mlxfn; the
# rest use quantized/STFT/LSTM ops onnx2mlx does not implement, or fail at run
# time, so they stay on the MLX execution provider.
ONNX_SPECS: tuple[OnnxSpec, ...] = (
    OnnxSpec("desert-ant-labs/uhm", "main", "uhm-web-fp16.onnx", preconvert=True),
    OnnxSpec("desert-ant-labs/clear", "a1850043fc4ae6c7e644b572ab916f9a678b9d14", "clear-studio.onnx", preconvert=True),
    OnnxSpec("desert-ant-labs/clear", "a1850043fc4ae6c7e644b572ab916f9a678b9d14", "clear-natural.onnx", preconvert=True),
    OnnxSpec("desert-ant-labs/who", "main", "onnx-int8/voice_3256.onnx", preconvert=True),
    # MLX EP fallback: unsupported quantized ops / onnx2mlx runtime bugs.
    OnnxSpec("desert-ant-labs/toxic", "3553f77942789ade867a462387bc2dbf8e92743f", "toxic.onnx"),
    OnnxSpec("desert-ant-labs/toxic-en", "main", "toxic-en.onnx"),
    OnnxSpec("desert-ant-labs/who", "main", "onnx-int8/encoder_6000.onnx"),
    OnnxSpec("desert-ant-labs/who", "main", "onnx-int8/encoder_30000.onnx"),
    OnnxSpec("desert-ant-labs/who", "main", "onnx-int8/queries_6000.onnx"),
    OnnxSpec("desert-ant-labs/who", "main", "onnx-int8/queries_30000.onnx"),
    OnnxSpec("istupakov/parakeet-tdt-0.6b-v3-onnx", "main", "nemo128.onnx"),
    OnnxSpec("istupakov/parakeet-tdt-0.6b-v3-onnx", "main", "encoder-model.int8.onnx"),
    OnnxSpec("istupakov/parakeet-tdt-0.6b-v3-onnx", "main", "encoder-model.onnx", "encoder-model.onnx*"),
    OnnxSpec("istupakov/parakeet-tdt-0.6b-v3-onnx", "main", "decoder_joint-model.int8.onnx"),
    OnnxSpec("istupakov/parakeet-tdt-0.6b-v3-onnx", "main", "decoder_joint-model.onnx"),
)


def spec_for(repo_id: str, file: str) -> OnnxSpec | None:
    """Find the catalog entry from a repo path or just a basename (Model.graph sees the latter)."""
    name = Path(file).name
    return next(
        (s for s in ONNX_SPECS if s.repo_id == repo_id and Path(s.file).name == name),
        None,
    )


# --- the conversion cache ----------------------------------------------------------------------


def graph_key(repo_id: str, revision: str, file: str, caps: Capabilities) -> str:
    """Stable identity of a converted graph; versions and the schema version invalidate it."""
    raw = f"{SETUP_VERSION}|{repo_id}|{revision}|{file}|{caps.mlx_version}|{caps.converter_version}"
    return hashlib.sha256(raw.encode()).hexdigest()[:20]


def _manifest_path(cache_dir: Path) -> Path:
    return cache_dir / "manifest.json"


def _read_manifest(cache_dir: Path) -> dict[str, Any]:
    path = _manifest_path(cache_dir)
    if not path.is_file():
        return {"version": SETUP_VERSION, "entries": {}}
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data.get("entries"), dict) else {"version": SETUP_VERSION, "entries": {}}
    except (OSError, ValueError):
        return {"version": SETUP_VERSION, "entries": {}}


def _write_manifest(cache_dir: Path, data: dict[str, Any]) -> None:
    cache_dir.mkdir(parents=True, exist_ok=True)
    path = _manifest_path(cache_dir)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True))
    tmp.replace(path)  # atomic: a lazy load may read while first-start conversion writes


@dataclass(frozen=True)
class GraphIO:
    """Names, shapes and dtypes the ONNX graph declared, captured at conversion time."""

    input_names: tuple[str, ...]
    output_names: tuple[str, ...]
    input_shapes: dict[str, tuple[int | str | None, ...]]
    dtypes: dict[str, str]
    dynamic: bool

    def to_json(self) -> dict[str, Any]:
        return {
            "input_names": list(self.input_names),
            "output_names": list(self.output_names),
            "input_shapes": {k: list(v) for k, v in self.input_shapes.items()},
            "dtypes": self.dtypes,
            "dynamic": self.dynamic,
        }

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> GraphIO:
        return cls(
            input_names=tuple(data["input_names"]),
            output_names=tuple(data["output_names"]),
            input_shapes={k: tuple(v) for k, v in data["input_shapes"].items()},
            dtypes=dict(data["dtypes"]),
            dynamic=bool(data["dynamic"]),
        )


def _collect_ops(graph: Any) -> set[str]:
    import onnx

    ops = {n.op_type for n in graph.node}
    for node in graph.node:
        for attr in node.attribute:
            if attr.type == onnx.AttributeProto.GRAPH:
                ops |= _collect_ops(attr.g)
    return ops


def _graph_io(model: Any) -> GraphIO:
    initializers = {i.name for i in model.graph.initializer}
    input_names = tuple(i.name for i in model.graph.input if i.name not in initializers)
    output_names = tuple(o.name for o in model.graph.output)
    shapes: dict[str, tuple[int | str | None, ...]] = {}
    dtypes: dict[str, str] = {}
    dynamic = False
    for inp in model.graph.input:
        if inp.name not in input_names:
            continue
        tt = inp.type.tensor_type
        dims: list[int | str | None] = []
        for dim in tt.shape.dim:
            if dim.HasField("dim_value") and dim.dim_value > 0:
                dims.append(int(dim.dim_value))
            else:
                dims.append(dim.dim_param or None)
                dynamic = True
        shapes[inp.name] = tuple(dims)
        dtypes[inp.name] = _ONNX_DTYPES.get(tt.elem_type, "float32")
    return GraphIO(input_names, output_names, shapes, dtypes, dynamic)


def _sample_arrays(io: GraphIO) -> list[Any]:
    """Example inputs for the export trace: declared sizes, or 1 for symbolic dims."""
    import mlx.core as mx
    import numpy as np

    return [
        mx.array(np.zeros([d if isinstance(d, int) and d > 0 else 1 for d in io.input_shapes[name]], dtype=np.dtype(io.dtypes[name])))
        for name in io.input_names
    ]


def convert_graph(path: Path, key: str, cache_dir: Path) -> GraphIO:
    """Convert one ONNX graph's weights to MLX and cache them as safetensors.

    Raises if the graph uses an op ``onnx2mlx`` does not implement, or if the
    converted callable fails a smoke run (both mean: use the execution provider).
    Only the weights are stored: the callable is rebuilt from the graph and these
    weights on load, bound to the loading thread's MLX streams.
    """
    import mlx.core as mx
    import numpy as np
    import onnx
    from onnx import numpy_helper
    from onnx2mlx import convert_to_mlx
    from onnx2mlx.ops import OP_REGISTRY

    model = onnx.load(str(path))
    unsupported = _collect_ops(model.graph) - set(OP_REGISTRY)
    if unsupported:
        raise NotImplementedError(f"ONNX ops unsupported by onnx2mlx: {', '.join(sorted(unsupported))}")

    io = _graph_io(model)
    fn = convert_to_mlx(model, float64_mode="use_fp32")
    result = fn(*_sample_arrays(io))  # catches graphs that convert but fail at run time
    mx.eval(*(result if isinstance(result, (list, tuple)) else (result,)))

    weights: dict[str, Any] = {}
    for init in model.graph.initializer:
        array = numpy_helper.to_array(init)
        weights[init.name] = mx.array(array.astype(np.float32) if array.dtype == np.float64 else array)

    artifacts = cache_dir / "artifacts"
    artifacts.mkdir(parents=True, exist_ok=True)
    target = artifacts / f"{key}.safetensors"
    mx.save_safetensors(str(target), weights, metadata={"format": "mlx"})
    return io


def record_conversion(
    path: Path, key: str, cache_dir: Path, *, label: str
) -> dict[str, Any]:
    """Convert `path` once, recording success or the reason for failure in the manifest.

    Conversion happens outside the lock: a large graph can take a while, and a
    concurrent tool must not block just because it wants to read the manifest.
    """
    with _MANIFEST_LOCK:
        previous = _read_manifest(cache_dir)["entries"].get(key)
    if previous and previous.get("status") in {"converted", "failed"}:
        return previous
    try:
        io = convert_graph(path, key, cache_dir)
        entry = {"status": "converted", "label": label, "io": io.to_json()}
    except Exception as e:
        entry = {"status": "failed", "label": label, "reason": f"{type(e).__name__}: {e}"}
    with _MANIFEST_LOCK:
        manifest = _read_manifest(cache_dir)
        manifest["entries"][key] = entry
        _write_manifest(cache_dir, manifest)
    return entry


def ensure_converted(
    spec: OnnxSpec, cache_dir: Path = DEFAULT_CACHE, *, allow_download: bool = False
) -> dict[str, Any]:
    """Convert a spec, using the local HF cache first; download only if allowed."""
    caps = capabilities()
    key = graph_key(spec.repo_id, spec.revision, spec.file, caps)
    with _MANIFEST_LOCK:
        entry = _read_manifest(cache_dir)["entries"].get(key)
    if entry and entry.get("status") in {"converted", "failed"}:
        return entry

    assets: Assets | None = None
    try:
        assets = fetch(spec.repo_id, (spec.download_pattern,), revision=spec.revision, local_files_only=True)
    except Exception:
        if allow_download:
            assets = fetch(spec.repo_id, (spec.download_pattern,), revision=spec.revision)
    if assets is None:
        with _MANIFEST_LOCK:
            manifest = _read_manifest(cache_dir)
            manifest["entries"][key] = {"status": "skipped", "label": spec.file, "reason": "not in local cache"}
            _write_manifest(cache_dir, manifest)
        return manifest["entries"][key]
    return record_conversion(assets.path(spec.file), key, cache_dir, label=f"{spec.repo_id}/{spec.file}")


def load_converted(assets: Assets, path: Path, cache_dir: Path = DEFAULT_CACHE) -> MlxRunner | None:
    """Build a runner from an already converted graph, if there is one."""
    caps = capabilities()
    if not caps.converter:
        return None
    name = path.name
    spec = spec_for(assets.repo_id, name)
    key = graph_key(spec.repo_id if spec else assets.repo_id, spec.revision if spec else assets.revision, name, caps)
    with _MANIFEST_LOCK:
        entry = _read_manifest(cache_dir)["entries"].get(key)
    artifact = cache_dir / "artifacts" / f"{key}.safetensors"
    if not entry or entry.get("status") != "converted" or not artifact.is_file():
        return None
    import mlx.core as mx
    import numpy as np
    import onnx
    from onnx import numpy_helper
    from onnx2mlx import convert_to_mlx

    io = GraphIO.from_json(entry["io"])
    weights = mx.load(str(artifact))
    model = onnx.load(path, load_external_data=False)
    for init in model.graph.initializer:
        if init.name in weights:
            array = np.asarray(weights[init.name])
            init.CopyFrom(numpy_helper.from_array(np.ascontiguousarray(array), name=init.name))
    return MlxRunner(
        convert_to_mlx(model, float64_mode="use_fp32"),
        input_names=io.input_names,
        output_names=io.output_names,
        input_shapes=io.input_shapes,
        dtypes=io.dtypes,
    )


def mlx_for(
    path: Path,
    assets: Assets,
    providers: Sequence[str],
    cache_dir: Path = DEFAULT_CACHE,
) -> tuple[Runner | None, Sequence[str]]:
    """Pick an MLX runner, or return the providers an OrtRunner should use.

    The graph's file is already local at this point, so a conversion attempted here
    never has to download anything. Explicit non-default providers (e.g. CUDA) win.
    """
    if not is_apple_silicon() or tuple(providers) != DEFAULT_PROVIDERS:
        return None, providers

    runner = load_converted(assets, path, cache_dir)
    if runner is None and capabilities().converter:
        spec = spec_for(assets.repo_id, path.name)
        key = graph_key(
            spec.repo_id if spec else assets.repo_id,
            spec.revision if spec else assets.revision,
            path.name,
            capabilities(),
        )
        entry = record_conversion(path, key, cache_dir, label=f"{assets.repo_id}/{path.name}")
        if entry["status"] == "converted":
            runner = load_converted(assets, path, cache_dir)
    if runner is not None:
        return runner, providers

    # Conversion unavailable or failed: keep ONNX, run it on the MLX GPU where possible.
    register_mlx_ep()
    return None, MLX_PROVIDERS if capabilities().ep else providers


def prepare_mlx_startup(cache_dir: Path = DEFAULT_CACHE) -> None:
    """One-time setup: convert the cheap graphs, remember the failures, enable the EP."""
    if not is_apple_silicon():
        return
    register_mlx_ep()
    if not capabilities().converter:
        with _MANIFEST_LOCK:
            manifest = _read_manifest(cache_dir)
            if not manifest.get("converter_notice"):
                manifest["converter_notice"] = True
                _write_manifest(cache_dir, manifest)
                _log("install the MLX extra for on-device conversion: uv sync --extra mlx (using the MLX execution provider)")
        return
    for spec in ONNX_SPECS:
        ensure_converted(spec, cache_dir, allow_download=spec.preconvert)


def start_mlx_setup(cache_dir: Path = DEFAULT_CACHE) -> None:
    """Register the EP now (before any session exists), then convert in the background.

    First start can download ~100 MB of weights; doing it on a daemon thread keeps
    MCP initialization from timing out. Lazy per-model conversion covers anything
    a tool needs before the background pass reaches it.
    """
    if not is_apple_silicon():
        return
    register_mlx_ep()

    def work() -> None:
        try:
            prepare_mlx_startup(cache_dir)
        except Exception as e:  # never let optional acceleration break the server
            _log(f"MLX setup failed, continuing with CPU: {type(e).__name__}: {e}")

    threading.Thread(target=work, name="vulcanus-mlx-setup", daemon=True).start()
