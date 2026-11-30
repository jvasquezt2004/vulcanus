"""The committed catalog.json must not drift from the tool registry.

Emitted by `vulcanus catalog --file catalog.json` — regenerate after any tool change.
"""
import json
from pathlib import Path

import pytest

from mcp_toolkit.cli import catalog_document
from vulcanus.mcp.main import LOCAL_TOOLS

COMMITTED = Path(__file__).parent.parent / "catalog.json"


def test_catalog_json_is_current():
    if not COMMITTED.exists():
        pytest.skip("catalog.json not committed yet")
    assert json.loads(COMMITTED.read_text()) == catalog_document("vulcanus", LOCAL_TOOLS)
