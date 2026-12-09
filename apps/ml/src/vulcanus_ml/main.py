import sys

from mcp_toolkit import run_cli

from .tools import TOOLS


def main(argv: list[str] | None = None) -> None:
    """`vulcanus-ml list`, `vulcanus-ml <tool> --help`, `vulcanus-ml <tool> --flags`."""
    raise SystemExit(run_cli("ml", TOOLS, sys.argv[1:] if argv is None else argv))
