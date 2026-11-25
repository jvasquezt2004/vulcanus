"""The two public interfaces, as separate processes: MCP over stdio (alone and behind a gateway) and the CLI."""

import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from huggingface_hub import constants
from PIL import Image

PROJECT = Path(__file__).parent.parent
SERVER = ["-m", "media_mcp.main"]
GATEWAY = ["-c", "from mcp_toolkit.main import main; main()"]


def session_calls(arguments, calls):
    """Start a server, run `calls(session)` against it and return what it returns."""

    async def run():
        parameters = StdioServerParameters(command=sys.executable, args=arguments)
        async with stdio_client(parameters) as (read, write), ClientSession(read, write) as session:
            await session.initialize()
            return await calls(session)

    return asyncio.run(asyncio.wait_for(run(), timeout=120))


@pytest.fixture
def photo(tmp_path):
    path = tmp_path / "photo.jpg"
    Image.new("RGB", (64, 48), (120, 130, 140)).save(path)
    return path


def check_flow(session_arguments, tool_name, photo):
    """Search for the tool, then run it enough times to cross the server's worker threads."""

    async def calls(session):
        assert [t.name for t in (await session.list_tools()).tools] == ["search_tools", "call_tool"]
        found = await session.call_tool("search_tools", {"query": "remove the background from a product photo"})
        assert tool_name in found.content[0].text

        bad = await session.call_tool("call_tool", {"name": tool_name, "arguments": {"image_file": "relative.png"}})
        assert bad.is_error and "must be absolute" in bad.content[0].text

        # Concurrent and repeated calls, as an agent makes them. The pool decides which threads serve these, so this
        # does not prove thread safety: test_eraser.py moves the model across threads on purpose.
        arguments = [{"image_file": str(photo), "output_file": str(photo.with_name(f"out{n}.png"))} for n in range(8)]
        results = await asyncio.gather(*(session.call_tool("call_tool", {"name": tool_name, "arguments": a}) for a in arguments))
        results.append(await session.call_tool("call_tool", {"name": tool_name, "arguments": {"image_file": str(photo)}}))
        for result in results:
            assert not result.is_error, result.content[0].text
            assert Image.open(result.structured_content["output_file"]).mode == "RGBA"

        refused = await session.call_tool("call_tool", {"name": tool_name, "arguments": arguments[0]})
        assert refused.is_error and "already exists" in refused.content[0].text

    session_calls(session_arguments, calls)


def test_serves_the_tool_over_mcp(photo):
    check_flow([*SERVER, "--no-embeddings"], "media__remove_background", photo)


def test_works_behind_the_desktop_gateway(photo, tmp_path):
    """The desktop puts every capability behind `mcp-gateway --mode proxy`, named after its id."""
    manifest = json.loads((PROJECT / "vulcanus-mcp.json").read_text())
    config = tmp_path / "servers.json"
    config.write_text(json.dumps({"mcpServers": {manifest["id"]: {"command": sys.executable, "args": [*SERVER, *manifest["args"]]}}}))
    # Each layer adds its server name: the gateway's "media" and the server's own.
    check_flow([*GATEWAY, "--no-embeddings", "--mode", "proxy", "--config", str(config)], "media__media__remove_background", photo)


def cli(*arguments):
    return subprocess.run([sys.executable, *SERVER, *arguments], capture_output=True, text=True, timeout=120)


def test_command_line(photo, tmp_path):
    listed = cli("list")
    assert listed.returncode == 0 and listed.stdout.startswith("remove_background  Remove the background")

    helped = cli("remove_background", "--help")
    assert helped.returncode == 0
    for flag in ["--image-file", "--output-file", "--mask-file", "--overwrite", "--no-overwrite", "--json"]:
        assert flag in helped.stdout

    done = cli("remove_background", "--image-file", str(photo), "--mask-file", str(tmp_path / "mask.png"))
    assert done.returncode == 0, done.stderr
    assert json.loads(done.stdout)["output_file"] == str(tmp_path / "photo_cutout.png")

    assert cli("remove_background").returncode == 2
    assert cli("remove_background", "--image-file", "relative.png").returncode == 2
    assert cli("nope").returncode == 2
    failed = cli("remove_background", "--image-file", str(tmp_path / "missing.png"))
    assert failed.returncode == 1 and not failed.stdout and "no file" in failed.stderr


@pytest.mark.skipif(sys.platform == "win32", reason="Windows does not take its data folder from HOME")
def test_onnx_runtime_writes_no_telemetry_files(photo, tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    environment = {k: v for k, v in os.environ.items() if k != "ORT_DISABLE_TELEMETRY"}
    # An empty home, so any telemetry file is new; the model still comes from the real cache.
    environment |= {"HOME": str(home), "HF_HOME": constants.HF_HOME, "MEDIA_MLX": "0"}

    done = subprocess.run([sys.executable, *SERVER, "remove_background", "--image-file", str(photo)],
                          env=environment, capture_output=True, text=True, timeout=120)

    assert done.returncode == 0, done.stderr
    assert json.loads(done.stdout)["backend"] == "onnx"
    assert [p.name for p in home.rglob("*") if "onnxruntime" in p.name or p.name == "deviceid"] == []
