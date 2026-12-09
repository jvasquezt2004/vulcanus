"""A tool whose module is imported only when it is actually used.

`charts list` and `charts --help` must not pay for pandas/plotly/scipy/statsmodels, so the tools are built here as
placeholders that read their name and description straight from the source file. The first access to anything else
(the args schema, a call) imports the real tool and delegates to it.
"""

import ast
import importlib
from pathlib import Path
from typing import Any

# The one constant every description concatenates; the source files read it from output.py.
SAVES = " Saves an interactive HTML file; set `png` to true to also get a PNG image."


def _read_class_attrs(module_path: Path, class_name: str) -> tuple[str, str]:
    """The `name` and `description` of a tool class, read from its source without importing the module."""
    tree = ast.parse(module_path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef) and node.name == class_name:
            attrs: dict[str, str] = {}
            for stmt in node.body:
                if isinstance(stmt, ast.Assign) and isinstance(stmt.targets[0], ast.Name) and stmt.targets[0].id in ("name", "description"):
                    attrs[stmt.targets[0].id] = _eval(stmt.value)
            if "name" in attrs and "description" in attrs:
                return attrs["name"], attrs["description"]
    raise ValueError(f"{class_name} not found in {module_path}")


def _eval(node: ast.AST) -> str:
    """Evaluate a string expression (literals and `+` concatenation) without importing anything."""
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        return _eval(node.left) + _eval(node.right)
    if isinstance(node, ast.Name) and node.id == "SAVES":
        return SAVES
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "join":
        # not used today; kept for safety
        return ""
    raise ValueError(f"cannot evaluate {ast.dump(node)}")


class LazyTool:
    def __init__(self, module: str, class_name: str, module_path: Path):
        self._module = module
        self._class_name = class_name
        self.name, self.description = _read_class_attrs(module_path, class_name)
        self._real = None

    def _load(self):
        if self._real is None:
            cls = getattr(importlib.import_module(self._module), self._class_name)
            self._real = cls()
        return self._real

    def __getattr__(self, attr: str) -> Any:
        return getattr(self._load(), attr)

    def __repr__(self) -> str:
        return f"<LazyTool {self.name}>"


def lazy(module: str, class_name: str, module_path: Path) -> LazyTool:
    return LazyTool(module, class_name, module_path)
