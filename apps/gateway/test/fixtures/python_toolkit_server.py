"""A real Python toolkit server (packages/mcp-toolkit) for the gateway tests: one tool behind search_tools/call_tool."""

from pydantic import BaseModel, Field

from mcp_toolkit import Tool, run_server


class GreetArgs(BaseModel):
    name: str = Field(description="Who to greet")


class GreetResult(BaseModel):
    greeting: str


class Greet(Tool[GreetArgs, GreetResult]):
    name = "greet"
    description = "Greet someone by name"

    def run(self, args: GreetArgs) -> GreetResult:
        return GreetResult(greeting=f"hello {args.name}")


run_server("py-kit", [Greet()])
