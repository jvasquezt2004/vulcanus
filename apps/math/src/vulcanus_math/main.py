import sys

from mcp_toolkit import run_cli

from .tools import TOOLS


def main(argv: list[str] | None = None) -> None:
    """`vulcanus-math list`, `vulcanus-math <tool> --help`, `vulcanus-math <tool> --flags`, `vulcanus-math catalog`."""
    raise SystemExit(run_cli("math", TOOLS, sys.argv[1:] if argv is None else argv))
