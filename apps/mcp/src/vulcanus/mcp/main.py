"""Serve Vulcanus model tools through the shared MCP toolkit."""

import sys

from mcp_toolkit import run_server
from vulcanus_redact.mlx import start_mlx_setup

from .tools.registry import LOCAL_TOOLS


def main(argv: list[str] | None = None):
    argv = sys.argv[1:] if argv is None else argv
    if not (argv and argv[0] == "catalog"):
        # Register the MLX provider and convert Apple Silicon graphs in the background.
        start_mlx_setup()
    run_server(
        name="vulcanus",
        tools=LOCAL_TOOLS,
        argv=argv,
        instructions="Models that run on this machine: audio and video (transcription, word times, speakers, fillers, language, speech cleanup, clips), text (language, toxicity, personal data, topics, emoji) and images (photo analysis, crops, duplicates, safety)",
    )


if __name__ == "__main__":
    main()
