"""Tools written in this project (the model tools), served to the gateway as one more source next to the downstream servers.

A tool is a class: the two pydantic models in its bases give the schemas the agent sees and the validation of what it sends,
`setup` loads what it needs (once, on the first call) and `run` does the work. `teardown` is called after the idle TTL.

    class TranscribeAudio(Tool[Args, Result]):
        name = "transcribe_audio"
        description = "What it does, for the agent"

        def setup(self): self.model = Model.load()
        def teardown(self): self.model = None
        def run(self, args: Args) -> Result: ...
"""

import asyncio
import json
import logging
import os
import threading
from abc import ABC, abstractmethod
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any, ClassVar, get_args, get_origin

from pydantic import BaseModel, ValidationError

log = logging.getLogger("vulcanus_mcp")

# Heavy tools (big models, long audio) take turns: memory and CPU are shared, and a call the agent gave up on keeps running.
_HEAVY_TURN = asyncio.Semaphore(1)

_progress: ContextVar[Callable[[float, float | None, str | None], None] | None] = ContextVar("progress", default=None)


def report_progress(done: float, total: float | None = None, message: str | None = None) -> None:
    """Tell the agent how far a tool is. Call it from `run`; it does nothing when the agent did not ask for progress."""
    sink = _progress.get()
    if sink:
        sink(done, total, message)


@contextmanager
def progress_to(sink: Callable[[float, float | None, str | None], None]) -> Iterator[None]:
    """Send `report_progress` of the tool running inside this block to `sink`."""
    token = _progress.set(sink)
    try:
        yield
    finally:
        _progress.reset(token)


@contextmanager
def progress_reporting(session) -> Iterator[None]:
    """Route `report_progress` of the tool running inside this block to the call being served (notifications/progress)."""
    loop = asyncio.get_running_loop()

    async def send(done: float, total: float | None, message: str | None) -> None:
        try:
            await session.report_progress(done, total, message)
        except Exception:  # noqa: BLE001 - progress is a courtesy: the tool must not fail because the client went away
            log.debug("could not send progress", exc_info=True)

    def sink(done: float, total: float | None, message: str | None) -> None:  # called from the tool's thread
        asyncio.run_coroutine_threadsafe(send(done, total, message), loop)

    with progress_to(sink):
        yield


def idle_ttl() -> float:
    """Seconds of inactivity after which a loaded model is dropped. 0 disables the eviction."""
    try:
        return float(os.environ.get("VULCANUS_IDLE_UNLOAD_SECONDS", "600"))
    except ValueError:
        return 600.0


class Tool[Args: BaseModel, Result: BaseModel](ABC):
    name: ClassVar[str]
    description: ClassVar[str]
    heavy: ClassVar[bool] = False  # True: waits for its turn with the other heavy tools
    args_model: ClassVar[type[BaseModel]]
    result_model: ClassVar[type[BaseModel]]

    def __init_subclass__(cls, **kwargs):
        super().__init_subclass__(**kwargs)
        for base in getattr(cls, "__orig_bases__", ()):  # Tool[Args, Result]: the models are read from here
            if get_origin(base) is Tool:
                cls.args_model, cls.result_model = get_args(base)

    def __init__(self):
        self._ready = False
        self._lock = threading.Lock()
        self._idle_timer: threading.Timer | None = None

    @property
    def definition(self):
        # imported here: a tool used as a command line does not need the MCP SDK
        import mcp.types as types

        return types.Tool(name=self.name, description=self.description, input_schema=self.args_model.model_json_schema(),
                          output_schema=self.result_model.model_json_schema())

    def setup(self) -> None:
        """Load what `run` needs. Called once, before the first `run`."""

    def teardown(self) -> None:
        """Release what `setup` loaded. Called after the idle TTL; override to drop models."""

    @abstractmethod
    def run(self, args: Args) -> Result: ...

    def call(self, arguments: dict) -> BaseModel:
        """Validate and run in the calling thread, as a command line or a test does; the gateway uses `execute`."""
        return self._run_once_ready(self.args_model.model_validate(arguments))

    async def execute(self, arguments: dict) -> BaseModel:
        args = self.args_model.model_validate(arguments)
        if self.heavy:
            async with _HEAVY_TURN:
                return await asyncio.to_thread(self._run_once_ready, args)
        return await asyncio.to_thread(self._run_once_ready, args)  # models are CPU work: the gateway keeps answering meanwhile

    def _run_once_ready(self, args) -> BaseModel:
        with self._lock:
            self._cancel_idle_timer()
            if not self._ready:
                self.setup()
                self._ready = True
        try:
            return self.run(args)
        finally:
            with self._lock:
                if self._ready:
                    self._arm_idle_timer()

    def _arm_idle_timer(self) -> None:
        ttl = idle_ttl()
        if ttl <= 0:
            return
        self._idle_timer = threading.Timer(ttl, self._idle_unload)
        self._idle_timer.daemon = True
        self._idle_timer.start()

    def _cancel_idle_timer(self) -> None:
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None

    def _idle_unload(self) -> None:
        with self._lock:
            if not self._ready:
                return
            try:
                self.teardown()
            except Exception:  # noqa: BLE001 - a failed release must not kill the server
                log.warning("idle teardown failed", exc_info=True)
            self._ready = False


class LocalSource:
    """Has the shape of a `Downstream`, so the catalog and the gateway treat it as one more server."""

    def __init__(self, name: str, tools: list[Tool[Any, Any]], instructions: str | None = None):
        self.name = name
        self.instructions = instructions
        self._by_name = {t.name: t for t in tools}
        self.tools = [t.definition for t in tools]

    async def call(self, tool: str, arguments: dict):
        import mcp.types as types

        from .gateway import invalid_arguments, text_result

        try:
            result = (await self._by_name[tool].execute(arguments)).model_dump(mode="json")
        except ValidationError as e:
            return invalid_arguments(tool, e)
        except Exception as e:  # noqa: BLE001 - the agent should read what went wrong
            return text_result(f"{tool} failed: {e}", error=True)
        return types.CallToolResult(content=[types.TextContent(type="text", text=json.dumps(result, ensure_ascii=False))], structured_content=result)
