import json
import os
import tempfile
from collections import Counter
from pathlib import Path
from typing import Self

from pydantic import BaseModel, Field, field_validator, model_validator

from vulcanus.mcp.local import Tool
from vulcanus.models.redact.main import LABELS, Redact


class RedactPersonalDataArgs(BaseModel):
    text: str | None = Field(None, description="Text to redact; provide exactly one of text and text_file.")
    text_file: Path | None = Field(None, description="Absolute path to a UTF-8 text file to redact; provide exactly one of text and text_file.")
    min_confidence: float = Field(0.6, ge=0, le=1, description="Minimum model confidence, from 0 to 1; default 0.6.")
    labels: list[str] | None = Field(None, description="Optional labels to redact: GIVEN_NAME, SURNAME, STREET_NAME, BUILDING_NUMBER, SECONDARY_ADDRESS, CITY, STATE, ZIP_CODE, EMAIL, PHONE, CREDIT_CARD, BANK_ACCOUNT, ROUTING_NUMBER, IP_ADDRESS, URL, GOVERNMENT_ID, PASSPORT, DRIVERS_LICENSE, TAX_ID, SSN, IMEI, ORG. Default: all except ORG.")
    out: Path | None = Field(None, description="Absolute output path prefix without extension; defaults next to text_file or to a private temporary directory for inline text.")

    @field_validator("labels")
    @classmethod
    def valid_labels(cls, value: list[str] | None) -> list[str] | None:
        if value is not None and (invalid := set(value) - set(LABELS)):
            raise ValueError(f"Unknown labels: {', '.join(sorted(invalid))}; allowed: {', '.join(LABELS)}")
        return value

    @model_validator(mode="after")
    def one_input(self) -> Self:
        if (self.text is None) == (self.text_file is None):
            raise ValueError("Provide exactly one of text or text_file")
        return self


class RedactPersonalDataResult(BaseModel):
    redacted_text: str = Field(description="Text with detected personal data replaced by placeholders.")
    text_file: Path = Field(description="Absolute path to the redacted UTF-8 text file.")
    mapping_file: Path = Field(description="Absolute path to the JSON mapping, which contains real personal data.")
    counts: dict[str, int] = Field(description="Number of replacements per detected label.")


class RedactPersonalData(Tool[RedactPersonalDataArgs, RedactPersonalDataResult]):
    name = "redact_personal_data"
    description = (
        "Replace detected personal data with placeholders and return redacted text, output files and counts. "
        "The mapping file contains REAL personal data; protect it and use restore_personal_data to restore placeholders. "
        "Detection can miss or mislabel data: review before relying on it for compliance. "
        "Do not use this when no personal-data redaction is needed."
    )

    def setup(self) -> None:
        self.model = Redact.load()

    def run(self, args: RedactPersonalDataArgs) -> RedactPersonalDataResult:
        text = args.text if args.text is not None else args.text_file.read_text(encoding="utf-8")
        result = self.model.redact(text, min_confidence=args.min_confidence, labels=set(args.labels) if args.labels is not None else None)
        prefix = args.out or (args.text_file.with_suffix("") if args.text_file is not None else Path(tempfile.mkdtemp(prefix="vulcanus-redact-")) / "text")
        prefix = prefix.absolute()
        text_file = Path(f"{prefix}_redacted.txt")
        mapping_file = Path(f"{prefix}_mapping.json")
        text_file.parent.mkdir(parents=True, exist_ok=True)
        text_file.write_text(result.redacted_text, encoding="utf-8")
        mapping = {item.placeholder: item.model_dump(exclude={"placeholder"}) for item in result.items}
        fd = os.open(mapping_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            os.fchmod(file.fileno(), 0o600)
            json.dump(mapping, file, ensure_ascii=False, indent=2)
        return RedactPersonalDataResult(redacted_text=result.redacted_text, text_file=text_file, mapping_file=mapping_file,
                                        counts=dict(Counter(item.label for item in result.items)))
