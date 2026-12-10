import asyncio
import os
import sys
from pathlib import Path

import pytest

from memory_mcp.gateway import Gateway, SessionState
from memory_mcp.redact import ModelRedactor, RedactionUnavailable, models_command

FAKE = [sys.executable, str(Path(__file__).with_name("fake_models.py"))]
CHECKOUT_MODELS = Path(__file__).resolve().parents[2] / "models"


def executable(folder: Path, name: str) -> Path:
    path = folder / name
    path.write_text("#!/bin/sh\n")
    path.chmod(0o755)
    return path


def test_the_models_dir_override_runs_its_entry_with_bun(tmp_path):
    bun = executable(tmp_path, "bun")
    (tmp_path / "models" / "src").mkdir(parents=True)
    (tmp_path / "models" / "src" / "index.ts").write_text("")
    env = {"VULCANUS_MODELS_DIR": str(tmp_path / "models"), "PATH": str(tmp_path)}
    assert models_command(env, Path("/nowhere")) == [str(bun), str(tmp_path / "models" / "src" / "index.ts")]
    assert models_command({**env, "PATH": ""}, Path("/nowhere")) is None  # no bun


def test_then_the_command_on_path_then_the_checkout(tmp_path):
    bun = executable(tmp_path, "bun")
    assert models_command({"PATH": str(tmp_path)}, Path("/nowhere")) is None
    assert models_command({"PATH": str(tmp_path)}) == [str(bun), str(CHECKOUT_MODELS / "src" / "index.ts")]
    models = executable(tmp_path, "vulcanus-models")
    assert models_command({"PATH": str(tmp_path)}) == [str(models)]


def test_redaction_sends_the_texts_on_stdin_and_returns_them_in_order():
    assert ModelRedactor(FAKE).redact(["Ana lives in Berlin", "Ana"]) == ["[GIVEN_NAME_1] lives in Berlin", "[GIVEN_NAME_1]"]


def test_a_failing_model_reports_its_reason():
    with pytest.raises(RedactionUnavailable, match="model download refused"):
        ModelRedactor([*FAKE, "--fail"]).redact(["Ana lives in Berlin"])


def test_an_answer_of_the_wrong_shape_is_refused():
    with pytest.raises(RedactionUnavailable, match="returned no text"):
        ModelRedactor(["sh", "-c", 'cat >/dev/null; echo \'{"texts": ["a"]}\'', "--"]).redact(["a", "b"])


def test_without_vulcanus_models_recall_refuses_instead_of_returning_memories(tmp_path, monkeypatch):
    monkeypatch.setattr("memory_mcp.redact.models_command", lambda: None)
    gw = Gateway(tmp_path / "memory.db", use_embeddings=False)
    asyncio.run(gw.global_tools["memory_remember"].execute(SessionState(), {"text": "Ana lives in Berlin", "entities": ["Ana"]}))
    hidden = asyncio.run(gw.global_tools["memory_recall"].execute(SessionState(), {"query": "Ana", "redact": True}))
    assert hidden.is_error and "Redaction is unavailable" in hidden.content[0].text
    assert "Ana" not in hidden.content[0].text and not hidden.structured_content


@pytest.mark.skipif(not os.environ.get("VULCANUS_LIVE_MODELS"), reason="runs the Redact model through apps/models")
def test_live_redact_through_the_sdk():
    text, entity = ModelRedactor().redact(["Ana Pérez's email is ana@example.com", "Ana Pérez"])
    assert text == "[GIVEN_NAME_1] [SURNAME_1] email is [EMAIL_1]" and entity == "[GIVEN_NAME_1] [SURNAME_1]"
