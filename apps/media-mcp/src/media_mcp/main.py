"""Serve the media model tools through the shared MCP toolkit."""

from mcp_toolkit import run_server

from media_mcp.tools.remove_background import RemoveBackground


def main(argv: list[str] | None = None):
    run_server(
        name="media",
        tools=[RemoveBackground()],
        argv=argv,
        instructions="AI models for media files that run on this machine: removing the background from photos.",
    )


if __name__ == "__main__":
    main()
