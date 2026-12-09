"""Serve local tools and configured MCP servers through a searchable gateway."""

import argparse
import asyncio
import json
import logging
import os
import sys
from contextlib import AsyncExitStack
from pathlib import Path

import mcp.types as types
from mcp.server import NotificationOptions, Server, ServerRequestContext
from mcp.server.stdio import stdio_server
from mcp.server.subscriptions import ListenHandler
from mcp.shared.exceptions import MCPError
from pydantic import ValidationError

from .cli import Command, run_cli
from .config import MODES, Settings, load_servers
from .downstream import CATALOG_URI, Downstream
from .gateway import Gateway
from .local import LocalSource, progress_reporting
from .tools.base import call_tool


def build_server(gw: Gateway, name: str = "mcp-gateway", instructions: str | None = None) -> Server:
    async def list_tools(ctx: ServerRequestContext, params: types.PaginatedRequestParams | None) -> types.ListToolsResult:
        gw.engine.warm()  # an agent is here and will search; a gateway in front reads the catalog resource instead
        return types.ListToolsResult(tools=gw.visible(gw.state(ctx.session, ctx.protocol_version)))

    async def handle_call(ctx: ServerRequestContext, params: types.CallToolRequestParams) -> types.CallToolResult:
        st = gw.state(ctx.session, ctx.protocol_version)
        name, args = params.name, params.arguments or {}
        with progress_reporting(ctx.session):
            if name in gw.global_tools:
                return await gw.global_tools[name].execute(st, args)
            if st.modern or gw.mode == "proxy" or name not in st.loaded:
                return gw.unavailable_direct(name)
            return await call_tool.run(gw, st, name, args)

    async def list_resources(ctx: ServerRequestContext, params: types.PaginatedRequestParams | None) -> types.ListResourcesResult:
        return types.ListResourcesResult(resources=[types.Resource(uri=CATALOG_URI, name="Tool catalog", mime_type="application/json")])

    async def read_resource(ctx: ServerRequestContext, params: types.ReadResourceRequestParams) -> types.ReadResourceResult:
        if params.uri != CATALOG_URI:
            raise MCPError(code=types.INVALID_PARAMS, message=f"Unknown resource: {params.uri}")
        catalog = [entry.exposed().model_dump(mode="json", by_alias=True, exclude_none=True) for entry in gw.catalog.entries]
        return types.ReadResourceResult(contents=[types.TextResourceContents(uri=CATALOG_URI, mime_type="application/json", text=json.dumps(catalog))])

    return Server(
        name,
        instructions="\n\n".join(filter(None, [instructions, gw.instructions()])),
        on_list_tools=list_tools,
        on_call_tool=handle_call,
        on_list_resources=list_resources,
        on_read_resource=read_resource,
        on_subscriptions_listen=ListenHandler(gw.bus),
    )


async def run(settings: Settings, name: str, tools: list, instructions: str | None = None):
    servers = load_servers(settings.config) if settings.config else []
    holder: dict[str, Gateway] = {}

    async def on_change(d: Downstream):
        if "gw" in holder:
            await holder["gw"].on_downstream_change(d)

    async with AsyncExitStack() as stack:
        async def connect(cfg):
            d = Downstream(cfg, on_change)
            return d if await d.connect(stack, settings.connect_timeout) else None

        connected = [d for d in await asyncio.gather(*[connect(cfg) for cfg in servers]) if d is not None]
        sources = [LocalSource(name, tools, instructions)] if tools else []
        gw = holder["gw"] = Gateway([*sources, *connected], settings)
        for downstream in connected:
            downstream.start_listening(stack)
        print(f"{name}: {len(gw.catalog)} tools from {len(connected)} server(s), mode {settings.mode}", file=sys.stderr, flush=True)
        server = build_server(gw, name, instructions)
        options = server.create_initialization_options(notification_options=NotificationOptions(tools_changed=True))
        async with stdio_server() as (read, write):
            await server.run(read, write, options)


def run_server(name: str, tools: list, argv: list[str] | None = None, instructions: str | None = None,
               commands: dict[str, Command] | None = None):
    """Serve the tools over MCP. With a command first (`list`, a tool's name, or one of `commands`), run that one and exit instead."""
    argv = sys.argv[1:] if argv is None else argv
    if argv and not argv[0].startswith("-"):
        raise SystemExit(run_cli(name, tools, argv, commands))
    ap = argparse.ArgumentParser(prog=name, description=__doc__,
                                 epilog=f"Without the server: `{name} list` shows the tools, `{name} <tool> --help` their arguments.")
    ap.add_argument("--config", type=Path, default=os.environ.get("MCP_LAZY_CONFIG"),
                    help="JSON with other servers to front, in the usual {'mcpServers': {...}} format (env MCP_LAZY_CONFIG)")
    ap.add_argument("--mode", choices=MODES, default="both",
                    help="legacy clients: dynamic exposure, proxy calls, or both (default); 2026-07-28+ uses proxy")
    ap.add_argument("--top-k", type=int, default=5, help="tools a search returns")
    ap.add_argument("--max-loaded", type=int, default=12, help="tools kept in an agent's tool list before the least recently used is dropped")
    ap.add_argument("--no-embeddings", action="store_true", help="search with BM25 only (no model download)")
    ap.add_argument("--connect-timeout", type=float, default=60.0, help="seconds to wait for each server behind the gateway")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr, format="%(name)s: %(message)s")
    try:
        settings = Settings(config=args.config, mode=args.mode, top_k=args.top_k, max_loaded=args.max_loaded,
                            use_embeddings=not args.no_embeddings, connect_timeout=args.connect_timeout)
        asyncio.run(run(settings, name, tools, instructions))
    except (ValidationError, ValueError) as e:
        raise SystemExit(f"{name}: {e}") from e
    except KeyboardInterrupt:
        pass


def main(argv: list[str] | None = None):
    run_server("mcp-gateway", [], argv)


if __name__ == "__main__":
    main()
