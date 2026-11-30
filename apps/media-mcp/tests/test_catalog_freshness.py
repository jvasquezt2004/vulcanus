"""The committed catalog.json must not drift from the tool registry.

Emitted by `media-mcp catalog --file catalog.json` — regenerate after any tool change.
"""
import json
from pathlib import Path

import pytest

from mcp_toolkit.cli import catalog_document
from media_mcp.tools.remove_background import RemoveBackground

COMMITTED = Path(__file__).parent.parent / "catalog.json"


def test_catalog_json_is_current():
    if not COMMITTED.exists():
        pytest.skip("catalog.json not committed yet")
    assert json.loads(COMMITTED.read_text()) == catalog_document("media", [RemoveBackground()])
