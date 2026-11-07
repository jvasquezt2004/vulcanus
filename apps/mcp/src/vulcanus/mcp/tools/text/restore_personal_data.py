import json
import re
from pathlib import Path

from pydantic import BaseModel, Field

from vulcanus.mcp.local import Tool


_PLACEHOLDER = re.compile(r"\[[A-Z][A-Z_]*_[0-9]+\]")


class RestorePersonalDataArgs(BaseModel):
    text: str = Field(description="Text containing placeholders such as [EMAIL_1], for example an LLM reply.")
    mapping_file: Path = Field(description="Absolute path to the mapping JSON written by redact_personal_data; it contains real personal data.")


class RestorePersonalDataResult(BaseModel):
    restored_text: str = Field(description="Text with mapped placeholders replaced by their original values.")
    replaced: list[str] = Field(description="Distinct mapped placeholders replaced, in order of appearance.")
    unmapped: list[str] = Field(description="Distinct placeholder-shaped strings with no mapping, in order of appearance.")


class RestorePersonalData(Tool[RestorePersonalDataArgs, RestorePersonalDataResult]):
    name = "restore_personal_data"
    description = (
        "Restore personal data placeholders in text using a mapping produced by redact_personal_data; "
        "returns the restored text and replaced and unmapped placeholders. Do not use on text that must remain redacted. "
        "The mapping and restored text contain real personal data."
    )

    def run(self, args: RestorePersonalDataArgs) -> RestorePersonalDataResult:
        mapping = json.loads(args.mapping_file.read_text(encoding="utf-8"))
        replaced: dict[str, None] = {}
        unmapped: dict[str, None] = {}

        def replace(match: re.Match[str]) -> str:
            placeholder = match.group()
            if placeholder not in mapping:
                unmapped[placeholder] = None
                return placeholder
            replaced[placeholder] = None
            return mapping[placeholder]["original"]

        restored = _PLACEHOLDER.sub(replace, args.text)
        return RestorePersonalDataResult(restored_text=restored, replaced=list(replaced), unmapped=list(unmapped))
