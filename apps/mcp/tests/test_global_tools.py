import asyncio

import pytest
from pydantic import BaseModel

from vulcanus.mcp.config import Settings
from vulcanus.mcp.gateway import Gateway
from vulcanus.mcp.local import LocalSource, Tool


MEMORY_NAMES = {"memory_remember", "memory_recall", "memory_update", "memory_forget", "memory_consolidate", "memory_explore", "memory_entity"}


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
def test_global_tools_remain_available_and_execute(mode, tmp_path):
    async def scenario():
        gw = Gateway([LocalSource("local", [Echo()])], Settings(mode=mode, max_loaded=1, use_embeddings=False, memory_path=tmp_path / "memory.db"))
        st = gw.state(None)
        assert {t.name for t in gw.visible(st)} == {"search_tools", "call_tool", *MEMORY_NAMES}
        invalid = await gw.global_tools["search_tools"].execute(st, {})
        assert invalid.is_error and "query" in invalid.content[0].text
        found = await gw.global_tools["search_tools"].execute(st, {"query": "echo a message"})
        assert not found.is_error and "local__echo" in found.content[0].text
        result = await gw.global_tools["call_tool"].execute(st, {"name": "local__echo", "arguments": {"message": "hello"}})
        assert result.structured_content == {"message": "hello"}
        assert {"search_tools", "call_tool", *MEMORY_NAMES} <= {t.name for t in gw.visible(st)}

    asyncio.run(scenario())
