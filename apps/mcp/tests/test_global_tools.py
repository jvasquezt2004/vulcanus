import asyncio

import pytest
from pydantic import BaseModel

from mcp_toolkit import Tool
from mcp_toolkit.config import Settings
from mcp_toolkit.gateway import Gateway
from mcp_toolkit.local import LocalSource



class EchoArgs(BaseModel):
    message: str


class EchoResult(BaseModel):
    message: str


class Echo(Tool[EchoArgs, EchoResult]):
    name = "echo"
    description = "Echo a message"

    def run(self, args: EchoArgs) -> EchoResult:
        return EchoResult(message=args.message)


@pytest.mark.parametrize("mode", ["dynamic", "proxy", "both"])
def test_global_tools_remain_available_and_execute(mode):
    async def scenario():
        gw = Gateway([LocalSource("local", [Echo()])], Settings(mode=mode, max_loaded=1, use_embeddings=False))
        st = gw.state(None, "2025-11-25")
        assert {t.name for t in gw.visible(st)} == {"search_tools", "call_tool"}
        invalid = await gw.global_tools["search_tools"].execute(st, {})
        assert invalid.is_error and "query" in invalid.content[0].text
        found = await gw.global_tools["search_tools"].execute(st, {"query": "echo a message"})
        assert not found.is_error and "local__echo" in found.content[0].text
        result = await gw.global_tools["call_tool"].execute(st, {"name": "local__echo", "arguments": {"message": "hello"}})
        assert result.structured_content == {"message": "hello"}
        assert {"search_tools", "call_tool"} <= {t.name for t in gw.visible(st)}

    asyncio.run(scenario())
