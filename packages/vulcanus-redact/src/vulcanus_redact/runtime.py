from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Mapping, Protocol, Sequence, cast

import numpy as np
import numpy.typing as npt
import onnxruntime as ort
from ai_edge_litert.interpreter import Interpreter

Array = npt.NDArray[np.generic]

_ORT_DTYPES = {
    "tensor(float)": np.float32,
    "tensor(float16)": np.float16,
    "tensor(double)": np.float64,
    "tensor(int64)": np.int64,
    "tensor(int32)": np.int32,
    "tensor(bool)": np.bool_,
}


class Runner(Protocol):
    """One compiled graph: named arrays in, named arrays out."""

    input_names: list[str]
    output_names: list[str]
    input_shapes: dict[str, tuple[int | str | None, ...]]

    def __call__(self, inputs: Mapping[str, object], outputs: Sequence[str] | None = None) -> dict[str, Array]: ...


class OrtRunner:
    def __init__(
        self,
        path: str | Path,
        *,
        providers: Sequence[str] = ("CPUExecutionProvider",),
        num_threads: int | None = None,
    ):
        options = ort.SessionOptions()
        if num_threads is not None:
            options.intra_op_num_threads = num_threads
        self.session = ort.InferenceSession(str(path), sess_options=options, providers=list(providers))
        self.input_names = [i.name for i in self.session.get_inputs()]
        self.output_names = [o.name for o in self.session.get_outputs()]
        self.input_shapes = {i.name: tuple(i.shape) for i in self.session.get_inputs()}
        self._dtypes = {i.name: _ORT_DTYPES[i.type] for i in self.session.get_inputs()}

    def __call__(self, inputs: Mapping[str, object], outputs: Sequence[str] | None = None) -> dict[str, Array]:
        feed = {name: np.asarray(value, dtype=self._dtypes[name]) for name, value in inputs.items()}
        names = list(outputs) if outputs is not None else self.output_names
        # ORT's stubs allow sparse tensors and sequences; our graphs only return dense arrays
        results = cast(list[Array], self.session.run(names, feed))
        return dict(zip(names, results, strict=True))


class MlxRunner:
    """An ONNX graph rebuilt as an MLX callable from cached converted weights.

    Same named-array contract as OrtRunner: inputs arrive in graph order and are
    cast to the dtypes the graph declared. Rebuilding on load (instead of importing
    a serialized `.mlxfn`) keeps the function bound to the loading thread's streams.
    """

    def __init__(
        self,
        function: Any,
        *,
        input_names: Sequence[str],
        output_names: Sequence[str],
        input_shapes: Mapping[str, tuple[int | str | None, ...]] | None = None,
        dtypes: Mapping[str, str] | None = None,
    ):
        self.function = function
        self.input_names = list(input_names)
        self.output_names = list(output_names)
        self.input_shapes = dict(input_shapes or {})
        self._dtypes = dict(dtypes or {})

    def __call__(self, inputs: Mapping[str, object], outputs: Sequence[str] | None = None) -> dict[str, Array]:
        import mlx.core as mx  # optional, Apple Silicon only

        args = [mx.array(np.asarray(inputs[name], dtype=np.dtype(self._dtypes.get(name, "float32")))) for name in self.input_names]
        result = self.function(*args)
        arrays = list(result) if isinstance(result, (list, tuple)) else [result]
        mx.eval(*arrays)
        if len(self.output_names) != len(arrays):
            raise ValueError(f"graph returned {len(arrays)} outputs, expected {len(self.output_names)}")
        values = {name: np.asarray(array) for name, array in zip(self.output_names, arrays, strict=True)}
        return {name: values[name] for name in outputs} if outputs is not None else values


def _short(name: str) -> str:
    """TFLite names its tensors "serving_default_<name>" (inputs) and "..._output" (outputs)."""
    return name.removeprefix("serving_default_").removesuffix("_output")


class LiteRtRunner:
    """A `.tflite` graph. Tensors are addressed by their short names (see `_short`).

    The interpreter runs on one thread unless told otherwise, which is 4x slower than using the
    machine on the big models, so `num_threads=None` here means all cores.
    """

    def __init__(self, path: str | Path, *, num_threads: int | None = None):
        self.interpreter = Interpreter(model_path=str(path), num_threads=num_threads or os.cpu_count() or 1)
        self.interpreter.allocate_tensors()
        self._inputs = {_short(d["name"]): d for d in self.interpreter.get_input_details()}
        self._outputs = {_short(d["name"]): d for d in self.interpreter.get_output_details()}
        self.input_names = list(self._inputs)
        self.output_names = list(self._outputs)
        self.input_shapes: dict[str, tuple[int | str | None, ...]] = {
            name: tuple(int(n) for n in d["shape"]) for name, d in self._inputs.items()
        }

    def __call__(self, inputs: Mapping[str, object], outputs: Sequence[str] | None = None) -> dict[str, Array]:
        for name, value in inputs.items():
            detail = self._inputs[name]
            self.interpreter.set_tensor(detail["index"], np.asarray(value, dtype=detail["dtype"]))
        self.interpreter.invoke()
        names = list(outputs) if outputs is not None else self.output_names
        return {name: self.interpreter.get_tensor(self._outputs[name]["index"]).copy() for name in names}


class LiteRtSignatures:
    """A `.tflite` that holds several named functions ("signatures") sharing one set of weights.

    Call it with the function's name: `model("photo", {"image": pixels})`. Inputs and outputs are
    addressed by the names the signature declares.
    """

    def __init__(self, path: str | Path, *, num_threads: int | None = None):
        self.interpreter = Interpreter(model_path=str(path), num_threads=num_threads or os.cpu_count() or 1)
        self.names = list(self.interpreter.get_signature_list())
        self._runners: dict[str, Any] = {}

    def __call__(self, signature: str, inputs: Mapping[str, object], outputs: Sequence[str] | None = None) -> dict[str, Array]:
        if signature not in self._runners:
            self._runners[signature] = self.interpreter.get_signature_runner(signature)
        runner = self._runners[signature]
        details = runner.get_input_details()
        result = runner(**{name: np.asarray(value, dtype=details[name]["dtype"]) for name, value in inputs.items()})
        return {name: np.array(result[name]) for name in (outputs if outputs is not None else result)}
