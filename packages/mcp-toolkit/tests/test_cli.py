"""The tools of a server run as commands: the same classes, without the gateway."""

import json

import pytest
from pydantic import BaseModel, Field

from mcp_toolkit import Tool, report_progress, run_cli, run_server


class ScaleArgs(BaseModel):
    values: list[float] = Field(min_length=1, description="Numbers to scale.")
    factor: float = Field(2, description="What to multiply by.")
    round_result: bool = Field(False, description="Round to whole numbers.")
    label: str | None = Field(None, description="Name of the result.")


class ScaleResult(BaseModel):
    values: list[float]
    label: str | None


class Scale(Tool[ScaleArgs, ScaleResult]):
    name = "scale_values"
    description = "Multiply numbers by a factor. Rounds on request."

    def run(self, args: ScaleArgs) -> ScaleResult:
        report_progress(1, 1, "scaled")
        if args.label == "boom":
            raise RuntimeError("the label exploded")
        values = [value * args.factor for value in args.values]
        return ScaleResult(values=[round(value) for value in values] if args.round_result else values, label=args.label)


def run(capsys, *argv, commands=None):
    code = run_cli("kit", [Scale()], list(argv), commands)
    captured = capsys.readouterr()
    return code, captured.out, captured.err


def test_list_names_every_tool_and_extra_command(capsys):
    code, out, _ = run(capsys, "list", commands={"extra": ("Something else", lambda argv: 0)})
    assert code == 0
    assert out.splitlines() == ["scale_values  Multiply numbers by a factor", "extra         Something else"]


@pytest.mark.parametrize("argv", [[], ["--help"], ["-h"], ["help"]])
def test_cli_help_never_starts_a_server(capsys, argv):
    code, out, err = run(capsys, *argv)
    assert code == 0 and "kit <command> [arguments]" in out and err == ""


def test_flags_become_validated_arguments(capsys):
    code, out, err = run(capsys, "scale_values", "--values", "1", "2.5", "--factor", "3", "--round-result", "--label", "tripled")
    assert code == 0
    assert json.loads(out) == {"values": [3, 8], "label": "tripled"}
    assert err == "scaled\n"  # progress goes to stderr, so stdout stays one JSON result


def test_json_arguments_are_overridden_by_flags(capsys):
    code, out, _ = run(capsys, "scale_values", "--json", '{"values": [1, 2], "factor": 10}', "--factor", "0.5")
    assert code == 0 and json.loads(out)["values"] == [0.5, 1]


def test_wrong_arguments_exit_2_and_say_what_is_wrong(capsys):
    code, out, err = run(capsys, "scale_values", "--factor", "many")
    assert code == 2 and out == ""
    assert err.startswith("Invalid arguments for scale_values: ") and "values: Field required" in err and "factor:" in err


@pytest.mark.parametrize("payload", ["{not json", "[1, 2]"])
def test_invalid_json_exits_2(capsys, payload):
    code, _, err = run(capsys, "scale_values", "--json", payload)
    assert code == 2 and "--json is not valid" in err


def test_a_failing_tool_exits_1_with_its_message(capsys):
    code, out, err = run(capsys, "scale_values", "--values", "1", "--label", "boom")
    assert code == 1 and out == "" and "scale_values failed: the label exploded" in err


def test_unknown_command_exits_2(capsys):
    code, _, err = run(capsys, "nope")
    assert code == 2 and "unknown command 'nope'" in err and "kit list" in err


def test_help_lists_each_argument(capsys):
    with pytest.raises(SystemExit) as stop:
        run_cli("kit", [Scale()], ["scale_values", "--help"])
    out = capsys.readouterr().out
    assert stop.value.code == 0
    assert all(text in out for text in ("--values VALUE [VALUE ...]", "--round-result, --no-round-result", "What to multiply by. (default: 2)", "(required)"))


def test_extra_command_receives_the_remaining_arguments(capsys):
    seen = []
    code, _, _ = run(capsys, "extra", "a", "--b", commands={"extra": ("Something else", seen.append)})
    assert code == 0 and seen == [["a", "--b"]]


def test_a_server_runs_a_command_instead_of_serving(capsys):
    with pytest.raises(SystemExit) as stop:
        run_server("kit", [Scale()], ["scale_values", "--values", "4"])
    assert stop.value.code == 0 and json.loads(capsys.readouterr().out)["values"] == [8]


def test_catalog_emits_the_static_document(capsys):
    code, out, _ = run(capsys, "catalog")
    assert code == 0
    document = json.loads(out)
    assert document["version"] == 1 and document["usesCatalog"] is True
    assert [tool["name"] for tool in document["tools"]] == ["kit__scale_values"]
    assert document["tools"][0]["inputSchema"]["required"] == ["values"]


def test_catalog_writes_a_file(tmp_path):
    target = tmp_path / "catalog.json"
    code = run_cli("kit", [Scale()], ["catalog", "--file", str(target)])
    assert code == 0
    document = json.loads(target.read_text())
    assert document["tools"][0]["name"] == "kit__scale_values"


def test_catalog_rejects_unknown_arguments(capsys):
    code, _, err = run(capsys, "catalog", "--bogus")
    assert code == 2 and "unknown argument '--bogus'" in err
