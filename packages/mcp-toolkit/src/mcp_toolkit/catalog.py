import re
from dataclasses import dataclass
from typing import Protocol

import mcp.types as types

# The resource a toolkit server publishes its tools under, with their original schemas: a gateway in front of it
# (vulcanus-gateway) indexes them from here and calls them through call_tool.
CATALOG_URI = "mcp-toolkit://catalog"


class ToolSource(Protocol):
    """Anything that offers tools to the catalog: the tools of this project (`LocalSource`), or a test stand-in."""

    tools: list[types.Tool]
    instructions: str | None

    @property
    def name(self) -> str: ...

    async def call(self, tool: str, arguments: dict) -> types.CallToolResult: ...


def slug(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]+", "_", text).strip("_") or "x"


def json_type(prop) -> str:
    """The type of a parameter; an optional one (`anyOf` with null) has the type of its other branch."""
    if not isinstance(prop, dict):
        return ""
    if "type" in prop:
        return str(prop["type"])
    return "|".join(sorted({str(b["type"]) for b in prop.get("anyOf", []) if isinstance(b, dict) and b.get("type") not in (None, "null")}))


@dataclass
class Entry:
    name: str  # what the agent sees: <server>__<tool>
    server: str
    tool: types.Tool  # the original definition

    @property
    def description(self) -> str:
        return (self.tool.description or "").strip()

    @property
    def schema(self) -> dict:
        return self.tool.input_schema or {"type": "object", "properties": {}}

    @property
    def params(self) -> list[tuple[str, str, str, bool]]:
        """(name, type, description, required) of each parameter."""
        props = self.schema.get("properties") or {}
        required = set(self.schema.get("required") or [])
        return [(n, json_type(p), str(p.get("description", "")) if isinstance(p, dict) else "", n in required) for n, p in props.items()]

    @property
    def text(self) -> str:
        """What the search looks at: name, description, every parameter's name and description."""
        params = " ".join(f"{n} {d}" for n, _, d, _ in self.params)
        return f"{self.tool.name} {self.server} {self.description} {params}".strip()

    @property
    def summary(self) -> str:
        """What the search understands: the tool's own name as words, and its description."""
        return f"{self.tool.name.rsplit('__', 1)[-1].replace('_', ' ')}: {self.description}"

    @property
    def short(self) -> str:
        first = self.description.split(". ")[0].rstrip(".").replace("\n", " ")
        return first if len(first) <= 70 else first[:67].rstrip() + "..."

    def exposed(self) -> types.Tool:
        """The tool as the agent receives it once loaded: the original definition under the gateway's name."""
        return self.tool.model_copy(update={"name": self.name})


class Catalog:
    def __init__(self, sources: list[ToolSource]):
        self.entries: list[Entry] = []
        self.by_name: dict[str, int] = {}
        for d in sources:
            for t in d.tools:
                base = f"{slug(d.name)}__{slug(t.name)}"
                name = base[:64]
                suffix = 1
                while name in self.by_name:
                    ending = f"_{suffix}"
                    name = base[:64 - len(ending)] + ending
                    suffix += 1
                self.by_name[name] = len(self.entries)
                self.entries.append(Entry(name, d.name, t))

    def __len__(self) -> int:
        return len(self.entries)

    def index_text(self, sources: list[ToolSource], full_below: int = 40) -> str:
        """A minimal map of what exists, for the description of search_tools."""
        if len(self.entries) <= full_below:
            return "Tools available:\n" + "\n".join(f"- {e.name}: {e.short}" for e in self.entries)
        counts: dict[str, int] = {}
        for e in self.entries:
            counts[e.server] = counts.get(e.server, 0) + 1
        notes = {d.name: (d.instructions or "").strip().split("\n")[0][:100] for d in sources}
        lines = [f"- {s} ({n} tools){': ' + notes[s] if notes.get(s) else ''}" for s, n in counts.items()]
        return "Tool groups:\n" + "\n".join(lines)
