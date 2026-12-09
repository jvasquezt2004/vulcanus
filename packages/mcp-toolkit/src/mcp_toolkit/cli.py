"""The tools of a server as a command line: `<server> list`, `<server> <tool> --help`, `<server> <tool> --flag value`.

The same classes the gateway serves, run in a process of their own. An agent with a shell (or a person, or a script)
can loop over files and pipe results without a round trip through the model for each call; what it gives up is
what a running server keeps between calls, such as a loaded model or a cached result."""

import argparse
import json
import sys
from collections.abc import Callable
from pathlib import Path
from types import NoneType, UnionType
from typing import Any, Union, get_args, get_origin

from pydantic import ValidationError

from .validation import problems
from .local import Tool, progress_to

# An extra command of one server, next to its tools: (what `list` says about it, what runs it with the remaining arguments)
Command = tuple[str, Callable[[list[str]], int | None]]


def kind(annotation: Any) -> str:
    """How a flag takes its value: 'bool' is a switch, 'list' takes several values, anything else takes one."""
    if get_origin(annotation) in (Union, UnionType):
        options = [option for option in get_args(annotation) if option is not NoneType]
        return kind(options[0]) if len(options) == 1 else "value"
    if annotation is bool:
        return "bool"
    return "list" if get_origin(annotation) in (list, tuple, set, frozenset) else "value"


def parser(prog: str, tool: Tool) -> argparse.ArgumentParser:
    """One flag per argument of the tool. Values stay text: the tool's model turns them into numbers and paths, and rejects what is wrong."""
    p = argparse.ArgumentParser(prog=f"{prog} {tool.name}", description=tool.description)
    p.add_argument("--json", metavar="OBJECT", help="every argument as one JSON object; flags given as well take precedence")
    for name, field in tool.args_model.model_fields.items():
        required = "required" if field.is_required() else f"default: {field.default}"
        common = {"dest": name, "default": argparse.SUPPRESS, "help": f"{field.description or ''} ({required})".strip()}
        flag = "--" + name.replace("_", "-")
        match kind(field.annotation):
            case "bool":
                p.add_argument(flag, action=argparse.BooleanOptionalAction, **common)
            case "list":
                p.add_argument(flag, nargs="+", metavar="VALUE", **common)
            case _:
                p.add_argument(flag, metavar="VALUE", **common)
    return p


def catalog_document(name: str, tools: list[Tool]) -> dict:
    """The static catalog document for this server.

    Exactly what the live `mcp-toolkit://catalog` resource serves today — the same entries built
    through the same `Catalog`/`LocalSource` code path — wrapped in the envelope the TypeScript
    gateway reads. Toolkit-based servers always route their calls through `call_tool`, so the
    envelope says `usesCatalog: true`.
    """
    from .catalog import Catalog
    from .local import LocalSource

    source = LocalSource(name, tools)
    entries = Catalog([source]).entries
    tools_payload = [entry.exposed().model_dump(mode="json", by_alias=True, exclude_none=True) for entry in entries]
    return {"version": 1, "usesCatalog": True, "tools": tools_payload}


def catalog_command(name: str, tools: list[Tool], argv: list[str]) -> int:
    """Emit this server's catalog as JSON: the document the static catalog resource serves today."""
    parser = argparse.ArgumentParser(prog=f"{name} catalog",
                                     description="Emit this server's tool catalog as JSON (the same document the mcp-toolkit://catalog resource serves).")
    parser.add_argument("--file", metavar="PATH", help="write the catalog to PATH instead of stdout")
    args, unknown = parser.parse_known_args(argv)
    if unknown:
        print(f"{name}: unknown argument {unknown[0]!r}", file=sys.stderr)
        return 2
    text = json.dumps(catalog_document(name, tools))
    if args.file:
        Path(args.file).write_text(text + "\n")
    else:
        print(text)
    return 0


def first_sentence(text: str, most: int = 110) -> str:
    sentence = text.strip().split(". ")[0].rstrip(".").replace("\n", " ")
    return sentence if len(sentence) <= most else sentence[:most - 3].rstrip() + "..."


def run_cli(name: str, tools: list[Tool], argv: list[str], commands: dict[str, Command] | None = None) -> int:
    """Run one command and return the exit code: 0 done, 1 the tool failed, 2 it was called wrongly."""
    commands = commands or {}
    by_name = {tool.name: tool for tool in tools}
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(f"Usage: {name} <command> [arguments]\n\n{name} list\n{name} <command> --help")
        return 0
    command, rest = argv[0], argv[1:]

    if command == "catalog":
        return catalog_command(name, tools, rest)
    if command == "list":
        rows = [(tool.name, first_sentence(tool.description)) for tool in tools] + [(extra, text) for extra, (text, _) in commands.items()]
        width = max((len(row[0]) for row in rows), default=0)
        print("\n".join(f"{row[0]:<{width}}  {row[1]}" for row in rows))
        print(f"\nArguments of a tool: {name} <tool> --help", file=sys.stderr)
        return 0
    if command in commands:
        return commands[command][1](rest) or 0
    if command not in by_name:
        print(f"{name}: unknown command {command!r}. Run `{name} list` to see the tools.", file=sys.stderr)
        return 2

    tool = by_name[command]
    flags = vars(parser(name, tool).parse_args(rest))
    try:
        arguments = json.loads(flags.pop("json") or "{}")
        if not isinstance(arguments, dict):
            raise ValueError("it must be an object")
    except ValueError as e:
        print(f"{name}: --json is not valid: {e}", file=sys.stderr)
        return 2

    try:
        with progress_to(lambda done, total, message: print(message or (f"{done:g}" if total is None else f"{done:g} of {total:g}"), file=sys.stderr)):
            result = tool.call({**arguments, **flags})
    except ValidationError as e:
        print(problems(tool.name, e), file=sys.stderr)
        return 2
    except Exception as e:  # noqa: BLE001 - the caller should read what went wrong, not a traceback
        print(f"{tool.name} failed: {e}", file=sys.stderr)
        return 1
    print(result.model_dump_json())
    return 0
