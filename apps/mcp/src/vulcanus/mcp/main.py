"""Fronts any number of MCP servers behind two tools, search_tools and call_tool; found tools can also join the agent's tool list."""

import argparse
import asyncio
import logging
import os
import sys
from contextlib import AsyncExitStack
from pathlib import Path

import mcp.types as types
from mcp.server import NotificationOptions, Server, ServerRequestContext
from mcp.server.stdio import stdio_server
from mcp.server.subscriptions import ListenHandler
from pydantic import ValidationError

from .config import MODES, Settings, load_servers
from .downstream import Downstream
from .gateway import Gateway
from .local import LocalSource, progress_reporting
from vulcanus.memory import default_path
from vulcanus.memory.protocol import PROTOCOL

from .tools.base import call_tool
from .tools.registry import LOCAL_TOOLS


def build_server(gw: Gateway) -> Server:
    async def list_tools(ctx: ServerRequestContext, params: types.PaginatedRequestParams | None) -> types.ListToolsResult:
        return types.ListToolsResult(tools=gw.visible(gw.state(ctx.session)))

    async def handle_call(ctx: ServerRequestContext, params: types.CallToolRequestParams) -> types.CallToolResult:
        st = gw.state(ctx.session)
        name, args = params.name, params.arguments or {}
        with progress_reporting(ctx.session):  # a tool that reports progress reaches this call's client
            if name in gw.global_tools:
                return await gw.global_tools[name].execute(st, args)
            return await call_tool.run(gw, st, name, args)  # a tool the agent found through the list

    async def list_prompts(ctx: ServerRequestContext, params: types.PaginatedRequestParams | None) -> types.ListPromptsResult:
        return types.ListPromptsResult(prompts=[types.Prompt(
            name="memory_protocol", description="How to use the long-term memory tools: when to recall, what to save, how to handle changes, secrets and deletion")])

    async def get_prompt(ctx: ServerRequestContext, params: types.GetPromptRequestParams) -> types.GetPromptResult:
        if params.name != "memory_protocol":
            raise ValueError(f"unknown prompt {params.name!r}")
        return types.GetPromptResult(description="Memory protocol", messages=[types.PromptMessage(role="user", content=types.TextContent(type="text", text=PROTOCOL))])

    return Server(
        "mcp-lazy",
        instructions=gw.instructions(),
        on_list_tools=list_tools,
        on_list_prompts=list_prompts,
        on_get_prompt=get_prompt,
        on_call_tool=handle_call,  # no input validation by the SDK: the server behind validates
        on_subscriptions_listen=ListenHandler(gw.bus),
    )


async def run(settings: Settings):
    servers = load_servers(settings.config) if settings.config else []
    holder: dict[str, Gateway] = {}

    async def on_change(d: Downstream):
        await holder["gw"].on_downstream_change(d)

    async with AsyncExitStack() as stack:  # connections are opened and closed in this one task
        connected = [d for d in (Downstream(cfg, on_change) for cfg in servers) if await d.connect(stack, settings.connect_timeout)]
        gw = holder["gw"] = Gateway([LocalSource("vulcanus", LOCAL_TOOLS, "Models that run on this machine: audio and video (transcription, word times, speakers, fillers, language, clips), text (language, toxicity, personal data, topics, emoji) and images (photo analysis, crops, duplicates, safety)"), *connected], settings)
        print(f"mcp-lazy: {len(gw.catalog)} tools from {len(connected)} server(s), mode {settings.mode}", file=sys.stderr, flush=True)
        server = build_server(gw)
        options = server.create_initialization_options(notification_options=NotificationOptions(tools_changed=True))
        async with stdio_server() as (read, write):
            await server.run(read, write, options)


def main(argv: list[str] | None = None):
    ap = argparse.ArgumentParser(prog="mcp-lazy", description=__doc__)
    ap.add_argument("--config", type=Path, default=os.environ.get("MCP_LAZY_CONFIG"),
                    help="JSON with other servers to front, in the usual {'mcpServers': {...}} format (env MCP_LAZY_CONFIG)")
    ap.add_argument("--mode", choices=MODES, default="both",
                    help="how found tools reach the agent: dynamic (they join its tool list), proxy (only through call_tool), both (default)")
    ap.add_argument("--top-k", type=int, default=5, help="tools a search returns")
    ap.add_argument("--max-loaded", type=int, default=12, help="tools kept in an agent's tool list before the least recently used is dropped")
    ap.add_argument("--no-embeddings", action="store_true", help="search with BM25 only (no model download)")
    ap.add_argument("--connect-timeout", type=float, default=60.0, help="seconds to wait for each server behind the gateway")
    ap.add_argument("--memory-db", type=Path, default=default_path(),
                    help="SQLite file of the agent's long-term memory (env VULCANUS_MEMORY_DB; default ~/.local/share/vulcanus/memory.db)")
    ap.add_argument("--core-chars", type=int, default=1500,
                    help="room in the server instructions for pinned and core memories, so the agent knows them without asking (0 = none; default 1500)")
    ap.add_argument("--auto-sweep", action="store_true",
                    help="once a day archive the memories that faded (unused and unimportant); reversible, and never deletes anything")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr, format="%(name)s: %(message)s")
    try:
        settings = Settings(config=args.config, mode=args.mode, top_k=args.top_k, max_loaded=args.max_loaded,
                            use_embeddings=not args.no_embeddings, connect_timeout=args.connect_timeout, memory_path=args.memory_db, auto_sweep=args.auto_sweep, core_chars=args.core_chars)
        asyncio.run(run(settings))
    except (ValidationError, ValueError) as e:
        raise SystemExit(f"mcp-lazy: {e}") from e
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
