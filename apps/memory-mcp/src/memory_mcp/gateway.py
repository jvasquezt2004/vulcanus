"""Memory service and tool execution helpers."""

import mcp.types as types
from pydantic import ValidationError

from . import FastEmbedder, MemoryStore
from .protocol import instructions


class SessionState:
    """Memory tools do not maintain per-session state."""


def text_result(text: str, error: bool = False) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=text)], is_error=error)


def invalid_arguments(tool: str, e: ValidationError) -> types.CallToolResult:
    problems = "; ".join(f"{'.'.join(map(str, err['loc'])) or 'arguments'}: {err['msg']}" for err in e.errors())
    return text_result(f"Invalid arguments for {tool}: {problems}", error=True)


class Gateway:
    def __init__(self, memory_path, *, use_embeddings=True, auto_sweep=False, core_chars=1500, project_scope=None):
        from .tools import MEMORY_TOOLS

        self.memory = MemoryStore(memory_path, FastEmbedder() if use_embeddings else None, auto_sweep=auto_sweep)
        self.global_tools = {tool.name: tool(self) for tool in MEMORY_TOOLS}
        self.core_chars = core_chars
        self.project_scope = project_scope
        self.scopes = ("user", project_scope) if project_scope and project_scope != "user" else ("user",)
        self.memory.auto_sweep_scopes = self.scopes
        self._redactor = None

    def instructions(self) -> str:
        scope_info = (f"Current project scope: {self.project_scope}. Default saves use this scope; "
                      "use scope='user' for facts and preferences applicable across projects."
                      if self.project_scope else "No project configured; default saves and reads use scope='user'.")
        return instructions(scope_info, self.memory.startup_memories(self.scopes) if self.core_chars else [], self.core_chars)

    def redactor(self):
        """Redaction through Desert Ant Labs' SDK, by way of `vulcanus-models` (see redact.py)."""
        if self._redactor is None:
            from .redact import ModelRedactor

            self._redactor = ModelRedactor()
        return self._redactor
