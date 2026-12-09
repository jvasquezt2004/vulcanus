"""The Vulcanus MCP toolkit.

`Tool`, `run_cli` and `report_progress` need only pydantic. `run_server` (and everything behind it) needs the `mcp` extra.
"""

from .cli import run_cli
from .local import Tool, report_progress

__all__ = ["Tool", "report_progress", "run_cli", "run_server"]


def __getattr__(name):
    if name == "run_server":
        from .main import run_server

        return run_server
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
