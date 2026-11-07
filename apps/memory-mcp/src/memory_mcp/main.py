"""Local long-term memory, exposed as a stdio MCP server."""

import argparse
import asyncio
import logging
import sys
from pathlib import Path

import mcp.types as types
from mcp.server import Server, ServerRequestContext
from mcp.server.stdio import stdio_server

from . import default_path
from .gateway import Gateway, SessionState, text_result
from .protocol import PROTOCOL, core_block
from .project import project_scope


def build_server(gateway: Gateway) -> Server:
    async def list_tools(ctx: ServerRequestContext, params: types.PaginatedRequestParams | None) -> types.ListToolsResult:
        return types.ListToolsResult(tools=[tool.definition for tool in gateway.global_tools.values()])

    async def handle_call(ctx: ServerRequestContext, params: types.CallToolRequestParams) -> types.CallToolResult:
        tool = gateway.global_tools.get(params.name)
        if tool is None:
            return text_result(f"Unknown tool: {params.name}", error=True)
        return await tool.execute(SessionState(), params.arguments or {})

    async def list_prompts(ctx: ServerRequestContext, params: types.PaginatedRequestParams | None) -> types.ListPromptsResult:
        return types.ListPromptsResult(prompts=[types.Prompt(
            name="memory_protocol", description="How to use the long-term memory tools: when to recall, what to save, how to handle changes, secrets and deletion")])

    async def get_prompt(ctx: ServerRequestContext, params: types.GetPromptRequestParams) -> types.GetPromptResult:
        if params.name != "memory_protocol":
            raise ValueError(f"unknown prompt {params.name!r}")
        return types.GetPromptResult(description="Memory protocol", messages=[types.PromptMessage(role="user", content=types.TextContent(type="text", text=PROTOCOL))])

    return Server("memory-mcp", instructions=gateway.instructions(), on_list_tools=list_tools,
                  on_list_prompts=list_prompts, on_get_prompt=get_prompt, on_call_tool=handle_call)


async def run(gateway: Gateway) -> None:
    try:
        server = build_server(gateway)
        async with stdio_server() as (read, write):
            await server.run(read, write, server.create_initialization_options())
    finally:
        gateway.memory.close()


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="memory-mcp", description=__doc__)
    parser.add_argument("--memory-db", type=Path, default=default_path(),
                        help="SQLite memory file (env VULCANUS_MEMORY_DB; default ~/.local/share/vulcanus/memory.db)")
    parser.add_argument("--no-embeddings", action="store_true", help="search by keywords only (no embedding model download)")
    parser.add_argument("--core-chars", type=int, default=1500, help="maximum characters of core memories in instructions (0 = none)")
    parser.add_argument("--auto-sweep", action="store_true", help="archive faded memories automatically once a day")
    parser.add_argument("--project", type=Path, help="Project folder; repository identity is shared across its worktrees")
    parser.add_argument("--project-scope", help="Explicit project scope override, e.g. project:legacy-name")
    parser.add_argument("--startup-context", action="store_true", help="Print bounded scoped past memory and exit without starting MCP")
    args = parser.parse_args(argv)
    if args.project_scope is not None and (not args.project_scope.strip() or args.project_scope.strip() == "user"):
        parser.error("--project-scope must be a non-empty project scope other than user")
    try:
        scope = args.project_scope.strip() if args.project_scope else (project_scope(args.project) if args.project else None)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    if args.startup_context:
        gateway = Gateway(args.memory_db, use_embeddings=False, project_scope=scope)
        try:
            print(core_block(gateway.memory.startup_memories(gateway.scopes), max(0, args.core_chars)))
        finally:
            gateway.memory.close()
        return
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr, format="%(name)s: %(message)s")
    try:
        asyncio.run(run(Gateway(args.memory_db, use_embeddings=not args.no_embeddings,
                                auto_sweep=args.auto_sweep, core_chars=args.core_chars, project_scope=scope)))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
