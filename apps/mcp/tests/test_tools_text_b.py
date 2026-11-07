import asyncio
import json

import pytest
from pydantic import ValidationError

from vulcanus.mcp.tools.text.detect_toxic_content import DetectToxicContent, DetectToxicContentArgs
from vulcanus.mcp.tools.text.redact_personal_data import RedactPersonalData, RedactPersonalDataArgs
from vulcanus.mcp.tools.text.restore_personal_data import RestorePersonalData, RestorePersonalDataArgs


@pytest.fixture(scope="module")
def redactor():
    tool = RedactPersonalData()
    tool.setup()
    tool._ready = True
    return tool


def test_toxicity_real_models():
    tool = DetectToxicContent()
    clean = tool.run(DetectToxicContentArgs(text="Have a lovely day, thanks for the help!", language="en"))
    assert clean.engine == "english" and not clean.flagged and clean.targets == []
    threat = tool.run(DetectToxicContentArgs(text="Ich werde dich umbringen", language="de"))
    assert threat.engine == "multilingual" and threat.language == "de"
    assert any(head.label == "THREAT" and head.flagged for head in threat.content)
    assert all(head.flagged for head in threat.targets)
    default = asyncio.run(tool.execute({"text": "Ich werde dich umbringen"}))
    assert default.engine == "multilingual" and default.language is None
    assert tool.definition.input_schema["properties"]["language"]
    with pytest.raises(ValidationError):
        asyncio.run(tool.execute({"text": 123}))


def test_redact_and_restore_real_model(redactor, tmp_path):
    original = "Reach me at anna.k@example.com please."
    source = tmp_path / "source.txt"
    source.write_text(original, encoding="utf-8")
    result = redactor.run(RedactPersonalDataArgs(text_file=source, labels=["EMAIL"]))
    assert result.redacted_text == "Reach me at [EMAIL_1] please."
    assert result.text_file.read_text(encoding="utf-8") == result.redacted_text
    assert result.counts == {"EMAIL": 1}
    mapping = json.loads(result.mapping_file.read_text(encoding="utf-8"))
    entry = mapping["[EMAIL_1]"]
    assert entry["original"] == "anna.k@example.com" and entry["label"] == "EMAIL"
    assert original[entry["start"]:entry["end"]] == entry["original"]
    assert result.mapping_file.stat().st_mode & 0o777 == 0o600
    restore = RestorePersonalData()
    restored = restore.run(RestorePersonalDataArgs(text="Contact [EMAIL_1] or [PHONE_9].", mapping_file=result.mapping_file))
    assert restored.restored_text == "Contact anna.k@example.com or [PHONE_9]."
    assert restored.replaced == ["[EMAIL_1]"] and restored.unmapped == ["[PHONE_9]"]
    via_execute = asyncio.run(restore.execute({"text": "[EMAIL_1]", "mapping_file": str(result.mapping_file)}))
    assert via_execute.restored_text == "anna.k@example.com"
    assert "mapping_file" in restore.definition.input_schema["properties"]
    with pytest.raises(ValidationError):
        asyncio.run(restore.execute({"text": "missing mapping"}))


def test_redact_execute_and_validation(redactor, tmp_path):
    result = asyncio.run(redactor.execute({"text": "Email anna.k@example.com", "labels": ["EMAIL"], "out": str(tmp_path / "call")}))
    assert result.redacted_text == "Email [EMAIL_1]"
    assert result.mapping_file.exists()
    assert "labels" in redactor.definition.input_schema["properties"]
    for args in ({"text": "x", "labels": ["NOT_A_LABEL"]}, {"text": "x", "text_file": str(tmp_path / "x")}, {"text": "x", "min_confidence": 2}):
        with pytest.raises(ValidationError):
            asyncio.run(redactor.execute(args))
